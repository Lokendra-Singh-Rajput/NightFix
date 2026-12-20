import { isDeepStrictEqual as same } from 'node:util'
import type { Deferred, Retry } from '../github/quota.ts'
import type { Mode } from '../shift/state.ts'
import { ensure } from '../../omega-tirion/storage.ts'
import { inspectSingle, plan, runShift } from '../shift/queue.ts'
import type { Claim, Outcome, Rule, State } from './state.ts'

export type Paths = { repo: string, data: string }
type Waiting = { status: 'deferred', denial: Deferred }
type Child = { base: string, rule: Rule, deadline: number, startedAt: number,
  watch?: { watchId: string, until: number }, retry?: Retry } &
  (Waiting | { status: 'paused' | 'running' } | { status: 'done', result: Outcome })
export type Local = {
  plan: (base: string, signal: AbortSignal) => Promise<Rule[]>
  inspect: (id: string) => Promise<Child>
  run: (command: Parameters<typeof runShift>[1], options: Required<Pick<NonNullable<Parameters<typeof runShift>[2]>,
    'signal' | 'started' | 'admission'>>) => Promise<void>
}

export function local(paths: Paths, mode: Mode = 'actual'): Local {
  return {
    async plan(base, signal) { return (await plan(paths, base, signal, mode)).rules },
    async run(command, options) { await runShift(paths, command, { ...options, simulated: mode === 'simulated' ? {} : undefined }) },
    async inspect(id) {
      const { base, startedAt, deadline, jobs: [job], status, watch, reason } = await inspectSingle(paths, id, mode)
      const identity = { base, startedAt, deadline, rule: job.rule, watch, retry: job.retry }
      if (status === 'deferred') {
        ensure(job.denial)
        return { ...identity, status, denial: job.denial }
      }
      if (status === 'running' || status === 'paused') return { ...identity, status }
      const result = status === 'drained' ? job.status : status
      ensure(result === 'local_verified' || result === 'rejected' || result === 'review' || result === 'expired')
      return { ...identity, status: 'done', result: { status: result, ...(reason ? { reason } : {}), patchHash: job.patchHash ?? null,
        previewId: job.childId ?? null, receipts: job.checkpoints } }
    }
  }
}

export const review: Outcome = { status: 'review', patchHash: null, previewId: null, receipts: [] }

// A response (including an exception) is not evidence. Re-read the exact shift
// on both return and restart. Never replace an intent with a new start.
export async function supervise(s: State, claim: Claim, fresh: boolean, worker: Local, signal: AbortSignal,
  now: () => number, started: (id: string) => void, retryNow = false): Promise<Outcome | Waiting | undefined> {
  let id = claim.shiftId
  const { base, deadline } = s
  async function reconcile() {
    ensure(id)
    const child = await worker.inspect(id)
    ensure(child.base === base && child.rule === claim.rule && child.startedAt >= claim.at &&
      child.deadline <= deadline && child.deadline > child.startedAt)
    if (child.watch || child.status === 'deferred' || claim.denial) {
      ensure(child.watch?.watchId === s.runId && child.watch.until === deadline)
    }
    if (child.status !== 'deferred') ensure(same(child.retry, claim.retry))
    return child
  }
  try {
    if (!fresh) {
      const child = await reconcile()
      if (child.status === 'done') {
        ensure(!claim.denial || claim.retry)
        return child.result
      }
      if (claim.retry) {
        // A durable retry intent seen on restart is never permission to call again.
        ensure(retryNow && child.status === 'deferred' && same(child.denial, claim.retry.denial) &&
          now() >= child.denial.reset && deadline - now() >= 16 * 60_000 && !signal.aborted)
      } else if (child.status === 'deferred') return { status: 'deferred', denial: child.denial }
      if (signal.aborted || now() >= deadline) return now() >= deadline ? review : undefined
    }
    const command = id ? { action: 'resume', runId: id } as const :
      { action: 'start', local: true, maxJobs: 1, maxMinutes: 16, base } as const
    ensure(id || (fresh && !signal.aborted && deadline - now() >= 16 * 60_000))
    try {
      await worker.run(command, { signal, admission: { base, rule: claim.rule, deadline, watchId: s.runId, retry: claim.retry }, started(child) {
        if (id) ensure(id === child)
        else started(child)
        id = child
      } })
    } catch { /* Lost response: only a validated terminal child can prove success. */ }
    const child = await reconcile()
    if (child.status === 'done') return child.result
    if (!claim.retry && child.status === 'deferred') return { status: 'deferred', denial: child.denial }
    if (!claim.retry && signal.aborted && now() < deadline) return undefined
  } catch { /* Unbound, missing, mismatched or uncertain dispatch. */ }
  return { ...review, reason: 'invalid_evidence' }
}
