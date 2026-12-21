import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { directory, ensure, hash, read, uuid } from '../../omega-tirion/storage.ts'
import type { TirionWorker } from '../../omega-tirion/worker.ts'
import { omegaId } from '../../surgeon/handoff.ts'
import type { Role } from './diagnostic.ts'

export const maxWait = 24 * 60 * 60_000
export type Denial = { role: Role, dispatchId: string, sessionId: string, reset: number, inputsHash: string, requestHash: string }
export type Deferred = { role: Role, reset: number, receiptHash: string }
export type Retry = { denial: Deferred, attemptId: string }
export const failures = ['unconfirmed', 'unsafe_effects', 'no_reset', 'provider_failure', 'quota_repeated'] as const
export type Failure = typeof failures[number]
export type Observation = { denial?: Denial, failure?: Failure }

export function validateDeferred(q: Deferred) {
  const { role, reset, receiptHash } = q
  ensure(same(q, { role, reset, receiptHash }) && ['detective', 'reproducer', 'surgeon'].includes(role) &&
    Number.isSafeInteger(reset) && reset > 0 && reset <= 8.64e15 && typeof receiptHash === 'string' && /^[a-f0-9]{64}$/.test(receiptHash))
}

// The aggregate has no promised machine-readable quota reset. Accept only a
// complete, single verdict. Never scrape stderr, final_text or a transcript.
export function resetTime(error: unknown, now: number) {
  if (typeof error !== 'string' || error.length > 160 || /[^ -~]/.test(error)) return
  const match = /^(?:ChatGPT )?quota exhausted; resets (?:in (?:(\d{1,2})h ?)?(?:(\d{1,4})m ?)?(?:(\d{1,5})s)?|at (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z))\.?$/i.exec(error)
  if (!match) return
  const [, h, m, s, utc] = match
  let reset: number
  if (utc) {
    reset = Date.parse(utc)
    const canonical = utc.includes('.') ? utc : utc.slice(0, -1) + '.000Z'
    if (!Number.isFinite(reset) || new Date(reset).toISOString() !== canonical) return
  } else {
    if (/ (?:\.|$)/.test(error) || (h && Number(m) >= 60) || ((m || h) && Number(s) >= 60)) return
    reset = now + ((Number(h ?? 0) * 60 + Number(m ?? 0)) * 60 + Number(s ?? 0)) * 1000
  }
  if (reset > now && reset - now <= maxWait) return reset
}

export function inputHash(part: string, test: string) { return hash(JSON.stringify([part, test])) }

function snapshot(root: string, part: string, test: string) {
  const names = test ? ['diagnose.ts', 'regression.test.ts'] : ['diagnose.ts']
  ensure(same(readdirSync(directory(root)).sort(), names))
  return [root, ...names.map(n => join(root, n))].map((path, index) => {
    const stat = lstatSync(path, { bigint: true })
    if (index) ensure(read(path, 2048) === (index === 1 ? part : test))
    return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.mode]
  })
}

// Zero counters only, without relying on undocumented counter names.
function idle(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0 &&
    Object.values(value).every(n => n === 0)
}

export function refusal(stdout: string, now: number): number | Failure {
  if (typeof stdout !== 'string' || stdout.length > 32_768 || Buffer.byteLength(stdout) > 32_768) return 'unconfirmed'
  try {
    const r = JSON.parse(stdout)
    // Reject duplicate keys and ambiguous scalar encodings, including escaped keys.
    const compact = stdout.replace(/"(?:[^"\\]|\\.)*"|\s+/g, token => token.startsWith('"') ? token : '')
    if (JSON.stringify(r) !== compact || r.schema_version !== 1 || r.provider !== 'openai_codex' ||
        r.exit_code !== 1 || r.exit_classification !== 'failure' || r.outcome?.status !== 'failed' ||
        (r.outcome.reason != null && r.outcome.reason !== 'failure') ||
        Object.keys(r.outcome).some(k => k !== 'status' && k !== 'reason')) return 'unconfirmed'
    if (r.model_steps !== 0 || !idle(r.tools) || (r.permissions != null && !idle(r.permissions)) ||
        (r.incomplete != null && (r.incomplete.had_tool_successes !== false || r.incomplete.left_work != null ||
          r.incomplete.reason != null || Object.keys(r.incomplete).some(k => !['had_tool_successes', 'reason', 'left_work'].includes(k)))) ||
        (r.final_text != null && r.final_text !== '') || r.stop_reason != null || r.proposed_plan != null || r.structured_output != null ||
        r.structured_output_error != null || r.sandbox_degraded || r.approval_bypass || r.provider_output_cap_violation != null ||
        [r.command_outcomes, r.deferred_inputs, r.mcp_degraded].some(v => v != null && !same(v, []))) return 'unsafe_effects'
    if (typeof r.error !== 'string' || !/^(?:ChatGPT )?quota exhausted(?:;|$)/i.test(r.error)) return 'provider_failure'
    return resetTime(r.error, now) ?? 'no_reset'
  } catch { return 'unconfirmed' }
}

// Read the single in-memory Omega session on this worker instance only. The
// pinned worker owns the command/profile, cancellation and success checks.
export async function watched(worker: TirionWorker, root: string, task: string, signal: AbortSignal,
  role: Role, dispatchId: string, part: string, test: string, observation: Observation) {
  const before = snapshot(root, part, test)
  try { return await worker.run(root, task) } catch {
    observation.failure = 'unconfirmed'
    const sessions = await worker['supervisor'].list()
    const session = sessions[0], result = session?.result
    if (!signal.aborted && sessions.length === 1 && session.task === task && session.parent?.runId === dispatchId && uuid.test(dispatchId) &&
        omegaId(session.id, 'subagent_session_') && session.status === 'failed' && !session.cancelRequestedAt && !session.error &&
        result?.status === 'failed' && result.exitCode === 1 && !result.timedOut && !result.cancelled) {
      const decision = refusal(result.stdout, Date.now())
      if (typeof decision !== 'number') observation.failure = decision
      else {
        observation.failure = 'unsafe_effects'
        if (same(before, snapshot(root, part, test))) {
          observation.denial = { role, dispatchId, sessionId: session.id, reset: decision,
            inputsHash: inputHash(part, test), requestHash: hash(task) }
          delete observation.failure
        }
      }
    }
    throw new Error('Unverified worker result')
  }
}
