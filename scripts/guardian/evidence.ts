import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { investigate } from '../detective/investigate.ts'
import { hash, original, patch, source, validateFix } from '../omega-tirion/fixture.ts'
import { directory, read, runPath, uuid } from '../omega-tirion/storage.ts'
import { loadHandoff, omegaId, timestamp } from '../surgeon/handoff.ts'

export type Reason = 'invalid_surgeon' | 'invalid_reproducer' | 'stale_link' | 'invalid_repair' | 'patch_mismatch' |
  'before_mismatch' | 'after_mismatch' | 'range_mismatch' | 'fixture_changed' | 'evidence_changed' | 'omega_unavailable' | 'cancelled'

export class Rejection extends Error {
  readonly reason: Reason
  constructor(reason: Reason) {
    super(reason)
    this.reason = reason
  }
}

export function requireCheck(condition: unknown, reason: Reason): asserts condition {
  if (!condition) throw new Rejection(reason)
}

// Never propagate parser, filesystem or subprocess messages into the receipt.
export function checked<T>(reason: Reason, operation: () => T): T {
  try { return operation() } catch { throw new Rejection(reason) }
}

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function metadata(raw: string, runId: string) {
  const r = JSON.parse(raw)
  requireCheck(r && JSON.stringify(r) === raw.trim(), 'invalid_surgeon')
  const { reproducerRunId, startedAt, finishedAt, durationMs, processId, worker, before, after } = r
  requireCheck(typeof reproducerRunId === 'string' && uuid.test(reproducerRunId) && reproducerRunId !== runId &&
    omegaId(processId, 'agent_process_') && omegaId(worker.sessionId, 'subagent_session_') &&
    Number.isSafeInteger(worker.modelSteps) && worker.modelSteps > 0, 'invalid_surgeon')
  requireCheck(timestamp(startedAt) && timestamp(finishedAt) && duration(durationMs) &&
    Date.parse(finishedAt) - Date.parse(startedAt) === durationMs && Date.parse(finishedAt) <= Date.now() &&
    duration(before.durationMs) && duration(after.durationMs) && duration(worker.durationMs) &&
    before.durationMs + after.durationMs + worker.durationMs <= durationMs + 2, 'invalid_surgeon')
  return { r, reproducerRunId: String(reproducerRunId), startedAt, finishedAt, durationMs, processId,
    worker: { sessionId: worker.sessionId, status: 'succeeded', exitCode: 0, modelSteps: worker.modelSteps,
      attempt: 1, durationMs: worker.durationMs },
    before: { exitCode: 1, tests: 1, passed: 0, failed: 1, skipped: 0, outcome: 'assertion: expected 1, actual 0',
      rangeChecks: 0, durationMs: before.durationMs },
    after: { exitCode: 0, tests: 1, passed: 1, failed: 0, skipped: 0, outcome: 'pass', rangeChecks: 3, durationMs: after.durationMs } }
}

function validateArithmetic(fixed: string) {
  validateFix(fixed)
  const [prefix, suffix] = original.split('end - start')
  const expression = fixed.slice(prefix.length, -suffix.length)
  requireCheck(fixed === prefix + expression + suffix && !/[\r\n;]|\d\d/.test(expression), 'invalid_repair')
  // Detective's parser only interprets a single return with binary +/- over the two parameters and literals.
  const analysis = investigate('inclusiveDays', fixed)
  requireCheck(analysis.status === 'not-diagnosed' && analysis.reason === 'contract-satisfied', 'invalid_repair')
}

export function inspectEvidence(dataDir: string, runId: string) {
  const { raw, fixed, diff, info } = checked('invalid_surgeon', () => {
    const dir = runPath(join(directory(dataDir), 'surgeon'), runId)
    requireCheck(isDeepStrictEqual(readdirSync(dir).sort(), ['fix.diff', 'fixed.ts', 'receipt.json']), 'invalid_surgeon')
    const raw = read(join(dir, 'receipt.json'), 8192)
    return { raw, fixed: read(join(dir, 'fixed.ts'), 2048), diff: read(join(dir, 'fix.diff'), 4096), info: metadata(raw, runId) }
  })
  const { r, ...expected } = info
  const handoff = checked('invalid_reproducer', () => loadHandoff(dataDir, expected.reproducerRunId))
  requireCheck(handoff.finishedAt <= expected.startedAt && handoff.detectiveRunId !== runId &&
    handoff.processId !== expected.processId && handoff.sessionId !== expected.worker.sessionId &&
    r.reproducerReceiptHash === handoff.receiptHash && r.testHash === handoff.testHash, 'stale_link')
  const hashes = { sourceHash: hash(original), fixedHash: hash(fixed), testHash: handoff.testHash,
    patchHash: hash(diff), reproducerReceiptHash: handoff.receiptHash }
  requireCheck(isDeepStrictEqual(r, { ...expected, ...hashes, mode: 'local-demo', runId, proposal: handoff.proposal,
    status: 'fixed', orchestratorExitCode: 0 }), 'invalid_surgeon')
  checked('invalid_repair', () => validateArithmetic(fixed))
  requireCheck(diff === patch(source, original, fixed), 'patch_mismatch')
  return { fixed, test: handoff.test, identity: { ...hashes, surgeonReceiptHash: hash(raw), reproducerRunId: expected.reproducerRunId } }
}
