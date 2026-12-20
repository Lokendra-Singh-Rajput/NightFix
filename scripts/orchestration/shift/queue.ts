import { lstatSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { setImmediate as yieldToTimers } from 'node:timers/promises'
import { defineHarness } from '@future-agi/omega-sdk'
import { allocate, DemoFailure, directory, ensure, hash, runPath, uuid } from '../../omega-tirion/storage.ts'
import { cleanHead, local, type Pin } from '../github/checkout.ts'
import { sha } from '../github/scout.ts'
import type { Observation, Retry } from '../github/quota.ts'
import { inspectDenial, inspectLocal, localCheckpoint, prepare, preview, type Context } from '../github/workflow.ts'
import type { Stage } from '../stages.ts'
import { candidates, limits, load, replay, save, type Change, type Limits, type Mode, type State } from './state.ts'

type Paths = Pick<Context, 'repo' | 'data'>
type Start = Limits & { action: 'start', local: true, base: string }
type Resume = { action: 'resume', runId: string }
type Options = {
  signal?: AbortSignal, started?: (id: string) => void,
  admission?: { base: string, rule: State['rules'][number], deadline: number, watchId?: string, retry?: Retry },
  simulated?: { afterCheckpoint?: (stage: Stage, childId: string) => Promise<void> }
}
const offline: typeof fetch = async () => { throw new Error('No shift transport') }

function summary(s: State, detailed: boolean) {
  const { jobs, status, last, watch } = replay(s)
  const end = s.events.at(-1)
  const now = status === 'running' || status === 'paused' ? Math.max(last, Date.now()) : last
  const { runId, mode, base, startedAt, deadline, maxJobs, maxMinutes } = s
  return { runId, mode, scope: 'local', remoteSonar: 'unverified', base, startedAt, deadline, maxJobs, maxMinutes,
    status, watch, reason: end?.type === 'review' ? end.reason : undefined, lastEventAt: last, elapsedMs: now - startedAt, activeMs: jobs.reduce((sum, j) => sum + j.activeMs, 0),
    verified: jobs.filter(j => j.status === 'local_verified').length, pending: jobs.filter(j => j.status === 'pending').length,
    jobs, events: detailed ? s.events : undefined }
}

export function inspect(data: string, id: string, detailed: boolean) {
  return summary(load(runPath(join(directory(data), 'shifts'), id)), detailed)
}

// The same Omega root serializes admission and execution. A new start never
// reclaims an intent, including one whose outcome is unknown after a crash.
async function select(paths: Paths, base: string, maxJobs: number, mode: Mode, signal: AbortSignal) {
  const claimed = new Set<string>()
  const root = join(paths.data, 'shifts')
  if (lstatSync(paths.data, { throwIfNoEntry: false }) && lstatSync(join(directory(paths.data), 'shifts'), { throwIfNoEntry: false })) {
    for (const name of readdirSync(directory(root))) {
      if (name === 'omega') continue
      const s = load(runPath(root, name))
      const { jobs, status } = replay(s)
      ensure(status !== 'running' && status !== 'paused', 'Resume the existing shift')
      if (s.base === base && s.mode === mode) for (const job of jobs) {
        if (job.status !== 'pending') claimed.add(job.rule)
      }
    }
  }
  const rules: State['rules'] = []
  for (const { rule, input } of candidates) {
    // Local prepare is synchronous despite its Promise. Don't chain up to five
    // checkout/diagnosis probes without servicing heartbeats and cancellation.
    await yieldToTimers()
    signal.throwIfAborted()
    if (claimed.has(rule)) continue
    try {
      await prepare({ ...paths, transport: offline }, { example: input, base }, signal)
    } catch (error) {
      if (error instanceof DemoFailure && error.message === 'Already correct') continue
      throw error
    }
    rules.push(rule)
    if (rules.length === maxJobs) break
  }
  return rules
}

export async function plan(paths: Paths, expected?: string, outer?: AbortSignal, mode: Mode = 'actual') {
  const base = cleanHead(paths.repo, expected)
  const limit = AbortSignal.timeout(90_000)
  const rules = await select(paths, base, 5, mode, outer ? AbortSignal.any([outer, limit]) : limit)
  return { status: 'plan', scope: 'local', base, rules, modelCalls: 0, remoteSonar: 'unverified' }
}

function targetFor(repo: string, base: string, rule: State['rules'][number]) {
  const caseId = candidates.find(c => c.rule === rule)!
  return { target: local(repo, { mode: 'local', caseId }, base), request: { example: caseId.input, base } }
}

type RecordChange = (change: Change) => void

function binding(s: State) {
  const at = s.events.findIndex(e => e.type === 'deferred')
  return hash(JSON.stringify({ ...s, events: s.events.slice(0, at < 0 ? s.events.length : at) }))
}

async function validateDenial(ctx: Context, s: State, target: Pin) {
  const { jobs: [job], watch } = replay(s)
  ensure(watch && job.childId)
  const { prior, link } = await inspectDenial(ctx, job.childId, target, binding(s))
  ensure(prior.completed.length === job.checkpoints.length && job.checkpoints.at(-1)?.checkpointId === prior.checkpoint!.id)
  for (const row of job.checkpoints) ensure(same(prior.evidence[row.stage], { runId: row.stageId, receiptHash: row.receiptHash }))
  if (job.denial) ensure(same(job.denial, link))
  return link
}

// A native checkpoint is durable before its callback. Repair a one-event gap,
// but never infer success from a child exit code, returned object or report.
async function reconcile(ctx: Context, s: State, index: number, target: Pin, record: RecordChange) {
  const job = replay(s).jobs[index]
  ensure(job.childId)
  const { state, patchHash } = await inspectLocal(ctx, job.childId, target, job.retry && { binding: binding(s), retry: job.retry })
  const count = job.checkpoints.length
  ensure(state.completed.length === count || state.completed.length === count + 1)
  for (const link of job.checkpoints) {
    const receipt = state.evidence[link.stage]
    ensure(receipt?.runId === link.stageId && receipt.receiptHash === link.receiptHash)
  }
  const last = job.checkpoints.at(-1)
  if (last && state.checkpoint!.completedNodeIds.at(-1) === last.stage) ensure(last.checkpointId === state.checkpoint!.id)
  if (state.completed.length > count) {
    const name = state.completed[count], receipt = state.evidence[name]!
    record({ type: 'checkpoint', stage: name, stageId: receipt.runId, receiptHash: receipt.receiptHash,
      checkpointId: state.checkpoint!.id })
  }
  if (job.status !== 'in_progress') {
    ensure(job.status === 'local_verified' ? patchHash && job.patchHash === patchHash :
      job.status === 'rejected' && state.status === 'review')
  } else if (patchHash) record({ type: 'local_verified', patchHash })
  else if (state.status === 'review') record({ type: 'rejected' })
  else ensure(state.status === 'running')
  return state.status
}

// Read-only admission for a supervising watch. A terminal result must still
// match its native journal, receipts and reconstructed diff. Only runShift
// under the shift lock may actually commit a missing checkpoint or resume.
export async function inspectSingle(paths: Paths, id: string, mode: Mode = 'actual') {
  const data = runPath(join(directory(paths.data), 'shifts'), id)
  const s = load(data)
  ensure(s.mode === mode && s.maxJobs === 1)
  const { jobs: [job], status } = replay(s)
  if (status === 'drained' || job.status === 'in_progress') {
    const { target } = targetFor(paths.repo, s.base, job.rule)
    const ctx = { repo: paths.repo, data, transport: offline }
    if (status === 'deferred') await validateDenial(ctx, s, target)
    else await reconcile(ctx, s, 0, target, () => {})
  }
  return summary(s, false)
}

async function execute(ctx: Context, s: State, outer: AbortSignal, options: Options) {
  const record: RecordChange = change => save(ctx.data, s, { at: Date.now(), ...change })
  const prior = replay(s), deadline = prior.attemptDeadline
  const signal = AbortSignal.any([outer, AbortSignal.timeout(Math.max(1, deadline - Date.now()))])
  const stopped = () => signal.aborted || Date.now() >= deadline
  const stop = () => record(prior.jobs[0].retry ? { type: 'review', reason: 'unconfirmed' } :
    { type: Date.now() >= deadline ? 'expired' : 'paused' })
  for (let i = 0; i < prior.index; i++) {
    const { target } = targetFor(ctx.repo, s.base, prior.jobs[i].rule)
    await reconcile(ctx, s, i, target, record)
  }
  while (true) {
    const { jobs, index, status } = replay(s)
    if (status !== 'running') break
    const job = jobs[index]
    if (job.status === 'pending' && stopped()) { stop(); break }
    const { request, target } = targetFor(ctx.repo, s.base, job.rule)
    if (job.status === 'in_progress' && !job.retry) {
      if (!job.childId) { record({ type: 'review', reason: 'missing_child' }); break }
      try {
        if (await reconcile(ctx, s, index, target, record) !== 'running') continue
      } catch {
        record({ type: 'review', reason: 'invalid_evidence' })
        break
      }
    }
    if (stopped()) { stop(); break }
    if (!job.childId) record({ type: 'intent', rule: job.rule })
    let child = job.childId
    const observation: Observation = {}
    try {
      await preview(ctx, {
        ...(child ? { resume: child } : { request }), signal, shift: { target, deadline,
          watch: prior.watch && { get binding() { return binding(s) }, observation, retry: job.retry } },
        started(id) {
          if (!child) record({ type: 'child', childId: id })
          else ensure(child === id)
          child = id
          ensure(!stopped())
        },
        async afterCheckpoint(stage, id) {
          ensure(id === child)
          record({ type: 'checkpoint', ...localCheckpoint(ctx.data, id, target, stage, job.retry) })
          await options.simulated?.afterCheckpoint?.(stage, id)
          signal.throwIfAborted()
        }
      })
    } catch {
      // Cancellation can leave a recoverable checkpoint. Validate the saved
      // journal below even when the preview did not return normally.
      if (!child) { record({ type: 'review', reason: 'preview_failed' }); break }
    }
    try {
      if (observation.denial && !job.retry && !stopped()) {
        record({ type: 'deferred', denial: await validateDenial(ctx, s, target) })
        break
      }
      if (await reconcile(ctx, s, index, target, record) !== 'running') continue
    } catch {
      record({ type: 'review', reason: observation.failure ?? 'invalid_evidence' })
      break
    }
    if (stopped()) stop()
    else record({ type: 'review', reason: 'preview_failed' })
    break
  }
  return summary(s, true)
}

export async function runShift(paths: Paths, command: Start | Resume, options: Options = {}) {
  ensure(process.version === 'v25.5.0')
  const startedAt = Date.now(), start = command.action === 'start'
  if (start) {
    ensure(command.local === true)
    limits(command)
    sha(command.base)
    cleanHead(paths.repo, command.base)
  } else ensure(command.action === 'resume' && typeof command.runId === 'string' && uuid.test(command.runId))
  const mode = options.simulated ? 'simulated' : 'actual'
  const root = directory(join(directory(paths.data, start), 'shifts'), start)
  const rootDir = directory(join(root, 'omega'), start)
  const owner = await defineHarness({ name: 'nightfix-shift', rootDir, sandbox: 'local' }).start()
  try {
    async function schedule(signal: AbortSignal) {
      let dir: string, s: State
      if (start) {
        const { base, maxJobs, maxMinutes } = command
        const rules = await select(paths, base, maxJobs, mode, signal)
        ensure(rules.length, 'Queue empty')
        // A watch planned outside this lock. Never substitute a newly selected job.
        if (options.admission) {
          signal.throwIfAborted()
          ensure(maxJobs === 1 && base === options.admission.base && rules[0] === options.admission.rule &&
            startedAt + maxMinutes * 60_000 <= options.admission.deadline && Date.now() < options.admission.deadline)
        }
        dir = allocate(root)
        s = { schema: 1, runId: basename(dir), mode, base, startedAt, deadline: startedAt + maxMinutes * 60_000,
          maxJobs, maxMinutes, rules, events: [] }
        const admission = options.admission
        ensure(!admission?.retry)
        save(dir, s, admission?.watchId ? { type: 'watch', watchId: admission.watchId, until: admission.deadline, at: startedAt } : undefined)
      } else {
        dir = runPath(root, command.runId)
        s = load(dir)
        const { status, watch, jobs: [job] } = replay(s)
        const admission = options.admission, retry = admission?.retry
        ensure(s.mode === mode && (retry ? status === 'deferred' : status === 'running' || status === 'paused'))
        if (watch) ensure(watch.watchId === admission?.watchId && watch.until === admission.deadline)
        if (options.admission) ensure(s.maxJobs === 1 && s.base === options.admission.base && s.rules[0] === options.admission.rule &&
          s.deadline <= options.admission.deadline)
        cleanHead(paths.repo, s.base)
        if (retry) {
          ensure(watch && same(job.denial, retry.denial))
          const { target } = targetFor(paths.repo, s.base, job.rule)
          await validateDenial({ repo: paths.repo, data: dir, transport: offline }, s, target)
          signal.throwIfAborted()
          save(dir, s, { at: Date.now(), type: 'retry', attemptId: retry.attemptId })
        } else save(dir, s, { at: Date.now(), type: 'resumed' })
      }
      options.started?.(s.runId)
      return execute({ repo: paths.repo, data: dir, transport: offline }, s, signal, options)
    }
    const agent = owner.defineAgentProcess({ name: 'scheduler', async main(context) {
      const signal = options.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal
      try { return await schedule(signal) } catch { throw new Error('Shift unavailable or inconsistent') }
    } })
    const result = await agent.start()
    ensure(!result.error && result.record.status === 'stopped' && result.value)
    return result.value
  } finally { await owner.stop() }
}
