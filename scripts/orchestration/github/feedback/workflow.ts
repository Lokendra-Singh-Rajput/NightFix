import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { defineWorkflow, FileOmegaDurableTaskJournalStore, toolStep } from '@future-agi/omega-core'
import { atomic, directory, ensure, hash, read, saveArtifact, uuid } from '../../../omega-tirion/storage.ts'
import { drive } from '../../index.ts'
import { stages, type Stage } from '../../stages.ts'
import { checkJournal, initial, save, validateCheckpoint, type WorkflowState } from '../../state.ts'
import { workerDetails } from '../stages.ts'
import { approved, type Context } from '../workflow.ts'
import { attribution, bind, snapshot, unchanged, type Bound } from './binding.ts'
import { correction, rebuild, type Attempt } from './correction.ts'
import { followup } from './update.ts'

const graph = defineWorkflow({ id: 'nightfix-feedback-4d', name: 'NightFix Sonar feedback',
  steps: stages.map(name => toolStep(name, name, { arguments: {} })) }).workflow
const lifetime = 960_000
export type Command = { pr: number, runId: string, originalHash: string } & (
  { action: 'correct' | 'resume' | 'retry' } | { action: 'update' | 'verify', patchHash: string })
type Options = { signal?: AbortSignal, afterCheckpoint?: (name: Stage, id: string) => Promise<void>, publisher?: () => typeof fetch }
type State = WorkflowState & { attempt: Attempt, deadline: number }

function versions(dir: string) {
  return { ...initial(dir).versions, schema: 3 }
}
function load(b: Bound, dir: string, number: number, previous: string) {
  const raw = read(join(directory(dir), 'state.json'))
  const { checksum, ...state } = JSON.parse(raw)
  const s = state as State
  ensure(checksum === hash(JSON.stringify(s)) && raw === JSON.stringify({ ...s, checksum }) + '\n' &&
    same(s.versions, versions(dir)) && uuid.test(s.runId) && Number.isSafeInteger(s.deadline))
  ensure(same(s.attempt, { runId: s.runId, number, previous, origin: b.origin, before: s.attempt.before }))
  attribution(b, s.attempt.before)
  return s
}

function summary(s: State, patchHash?: string, retryable = false) {
  const { origin, number, before } = s.attempt
  const reason = s.status === 'review' ? retryable ? 'worker_output_rejected' : `${stages[s.completed.length] ?? 'checkpoint'}_unverified`
    : s.status === 'cancelled' ? 'cancelled_or_expired' : undefined
  return { ...origin, attempt: number, attemptId: s.runId, before, status: s.status, reason, patchHash, retryable,
    completed: s.completed, evidence: s.evidence, after: null }
}

function localReport(dir: string, s: State, patchHash?: string) {
  const retryable = s.status === 'review' && s.attempt.number === 1 && existsSync(join(dir, 'rejected.json'))
  const result = summary(s, patchHash, retryable)
  saveArtifact(join(dir, 'local.json'), JSON.stringify(result) + '\n')
  return { ...result, exitCode: patchHash ? 0 : 1 }
}

// A second slot is available only after positive evidence that the first worker
// finished with invalid files. An ambiguous dispatch, cancellation or upload never qualifies.
function rejection(b: Bound, dir: string) {
  const s = load(b, dir, 1, b.origin.publicationHash)
  ensure(s.status === 'review' && same(s.completed, stages.slice(0, 3)) && same(Object.keys(s.evidence), s.completed) &&
    s.journalHash === hash(read(join(dir, 'tools.jsonl'))) && !existsSync(join(dir, 'intent.json')), 'No retryable rejection')
  validateCheckpoint(s, graph)
  correction(b, s.attempt).restore(b.ctx.repo, dir, s.evidence)
  const raw = read(join(dir, 'rejected.json'), 1024)
  const { runId, worker } = JSON.parse(raw)
  const dispatch = s.timeline.filter(e => e.type === 'dispatch')
  ensure(uuid.test(runId) && dispatch.length === 1 && dispatch[0].stage === 'surgeon' && dispatch[0].childId === runId &&
    raw === JSON.stringify({ runId, worker: workerDetails(worker) }) + '\n' &&
    read(join(dir, 'local.json')) === JSON.stringify(summary(s, undefined, true)) + '\n')
  return hash(read(join(dir, 'state.json')) + raw)
}

async function run(b: Bound, command: Command, options: Options, outer: AbortSignal) {
  const base = directory(join(b.a.dir, 'feedback'), command.action === 'correct')
  const first = join(base, '1'), second = join(base, '2')
  const start = command.action === 'correct' || command.action === 'retry'
  const number = command.action === 'retry' || existsSync(second) ? 2 : 1
  const dir = number === 1 ? first : second
  if (start && existsSync(dir)) throw new Error(number === 2 ? 'Attempts exhausted' : 'Attempt already exists')
  const previous = number === 1 ? b.origin.publicationHash : rejection(b, first)
  const storePath = join(dir, 'tools.jsonl')
  let s: State
  if (start) {
    const before = await snapshot(b, outer)
    if (before.status !== 'gate_failed') return { status: before.status, reason: 'reason' in before ? before.reason : before.status,
      exitCode: before.exitCode, mode: b.origin.mode, modelCalls: 0 }
    try { attribution(b, before) } catch { return { status: 'review', reason: 'unsupported_or_unattributed', exitCode: 1, modelCalls: 0 } }
    const runId = randomUUID()
    const attempt = { runId, number, previous, origin: b.origin, before }
    directory(dir, true)
    atomic(storePath, '')
    s = { ...initial(dir), versions: versions(dir), runId, attempt, deadline: Date.now() + lifetime }
  } else s = load(b, dir, number, previous)
  const { restore, execute } = correction(b, s.attempt)
  const store = new FileOmegaDurableTaskJournalStore(storePath)
  if (!start) {
    ensure(s.status === (command.action === 'resume' ? 'running' : 'local_verified'), 'Ineligible attempt status')
    if (s.checkpoint) await checkJournal(dir, s, store, graph)
    else ensure(command.action === 'resume' && read(storePath) === '' && s.journalHash === hash('') && !s.workflowRunId &&
      !s.completed.length && same(s.evidence, {}) && s.timeline[0]?.type === 'started' &&
      s.timeline.slice(1).every(event => event.type === 'resumed'), 'Unverified native claim')
    const verified = restore(b.ctx.repo, dir, s.evidence)
    if ('patchHash' in command) {
      ensure(s.checkpoint?.phase === 'finished' && verified && command.patchHash === verified.patchHash, 'Wrong correction digest')
      ensure(read(join(dir, 'local.json')) === JSON.stringify(summary(s, verified.patchHash)) + '\n')
      const patch = rebuild(b, dir)
      ensure(patch.tree === verified.tree && patch.patchHash === verified.patchHash && hash(patch.files[0].content) === verified.fixedHash)
      return followup(b, dir, s.attempt, patch, command.action, outer, options.publisher)
    }
    ensure(!existsSync(join(dir, 'local.json')))
    await unchanged(b, s.attempt.before, outer)
  }
  ensure(s.deadline > Date.now(), 'Correction deadline expired')
  const signal = AbortSignal.any([outer, AbortSignal.timeout(Math.max(1, s.deadline - Date.now()))])
  save(dir, s, { type: start ? 'started' : 'resumed' })
  let patchHash: string | undefined
  try {
    if (s.checkpoint?.phase !== 'finished') await drive(b.ctx.repo, dir, s, store, signal, options.afterCheckpoint, graph, restore, execute)
    await checkJournal(dir, s, store, graph)
    const verified = restore(b.ctx.repo, dir, s.evidence)
    ensure(verified && s.checkpoint?.phase === 'finished')
    signal.throwIfAborted()
    patchHash = verified.patchHash
    s.status = 'local_verified'
  } catch {
    s.status = signal.aborted ? 'cancelled' : 'review'
  }
  save(dir, s, { type: 'finished' })
  return localReport(dir, s, patchHash)
}

export function runFeedback(ctx: Context, command: Command, options: Options = {}) {
  const deadline = AbortSignal.timeout('patchHash' in command ? 240_000 : lifetime)
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline
  signal.throwIfAborted()
  return approved(ctx, command.runId, command.originalHash, async a => {
    signal.throwIfAborted()
    return run(bind(ctx, a, command.pr), command, options, signal)
  })
}
