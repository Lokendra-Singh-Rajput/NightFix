import { randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { defineHarness } from '@future-agi/omega-sdk'
import { allocate, directory, ensure, runPath, uuid } from '../../omega-tirion/storage.ts'
import { issue, plan } from '../issue/plan.ts'
import { preview } from '../issue/run.ts'
import { cleanHead } from '../github/checkout.ts'
import { local, review, supervise, type Local, type Paths } from './local.ts'
import { observe } from './observe.ts'
import { bounds, load, replay, reserve, save, type Change, type Start, type State } from './state.ts'

type Runtime = {
  dispatch?: Parameters<typeof preview>[4]
  now: () => number, monotonic: () => number, transport: typeof fetch,
  sleep: (ms: number, signal: AbortSignal) => Promise<void>, worker: Local
  heartbeat: (tick: () => void, ms: number) => () => void
}
type Command = Start | { action: 'resume', runId: string }
type Options = { simulated?: Runtime, signal?: AbortSignal, started?: (id: string) => void }

function admit(root: string, cmd: Command, mode: State['mode'], startedAt: number): State {
  if (cmd.action === 'resume') {
    const s = load(runPath(root, cmd.runId))
    const { status } = replay(s)
    ensure(s.mode === mode && (status === 'paused' || status === 'running'))
    return s
  }
  const { base, minutes, maxRepairs } = cmd
  for (const entry of readdirSync(root)) {
    if (entry === 'omega') continue
    const prior = load(runPath(root, entry))
    const { status, claims, attempts } = replay(prior)
    if (cmd.approvals && prior.approvals && mode === prior.mode) {
      const used = prior.approvals.filter(a => attempts.some(t => t.issue === a.issue))
      ensure(!cmd.approvals.some(a => used.some(t => t.pin === a.pin)), 'Already attempted this issue revision')
    }
    ensure(status !== 'running' && status !== 'paused', 'Resume the existing watch')
    // Phase 5A plan owns normal claims. Never fill a hole in its store after
    // an unbound dispatch or an unresolved watch interruption.
    if (!cmd.approvals && maxRepairs && prior.base === base && prior.mode === mode) {
      ensure(claims.every(c => c.shiftId && c.outcome && c.outcome.status !== 'review'))
    }
  }
  return { schema: 1, runId: basename(allocate(root)), mode, base, minutes, maxRepairs, startedAt,
    ...(cmd.approvals ? { approvals: cmd.approvals } : {}),
    deadline: startedAt + minutes * 60_000, events: [] }
}

async function schedule(repo: string, root: string, s: State, processId: string, outer: AbortSignal, runtime: Runtime, options: Options) {
  const { now, monotonic, worker } = runtime, dir = runPath(root, s.runId)
  const stop = new AbortController()
  const signal = AbortSignal.any([outer, stop.signal, AbortSignal.timeout(Math.max(1, s.deadline - now()))])
  let mono = monotonic(), failed = false
  const at = s.events.length ? now() : s.startedAt
  let view = save(dir, s, { type: 'segment', processId, at, gap: true })
  function record(change: Change) {
    const at = now(), current = monotonic(), delta = at - view.last
    const gap = delta > 65_000 || Math.abs(delta - (current - mono)) > 1_000
    mono = current
    try {
      if (delta < 0) {
        view = save(dir, s, { type: 'clock_error', at: view.last, gap: true })
        stop.abort()
        return
      }
      view = save(dir, s, { ...change, at, gap })
    } catch (error) {
      failed = true
      stop.abort()
      throw error
    }
  }
  options.started?.(s.runId)
  // One timer across sleeps, reads and repairs. Sample only when it actually fires.
  const clearHeartbeat = runtime.heartbeat(() => {
    if (signal.aborted) return
    try { record({ type: 'pulse' }) } catch { stop.abort() }
  }, 30_000)
  const live = () => !signal.aborted && now() >= view.last && now() < s.deadline
  async function repair(fresh: boolean, retryNow = false) {
    const result = await supervise(s, view.active!, fresh, worker, signal, now,
      shiftId => record({ type: 'child', shiftId }), retryNow)
    if (!result || stop.signal.aborted) return
    if (result.status === 'deferred') record({ type: 'quota_denied', denial: result.denial })
    else record({ type: 'outcome', result })
  }
  async function repairIssue(approval: NonNullable<typeof view.eligible>) {
    const number = approval.issue
    record({ type: 'issue_intent', issue: number })
    let candidate
    try {
      cleanHead(repo, s.base)
      const ticket = await issue(number, runtime.transport, signal)
      const pinned = plan(repo, s.base, ticket)
      ensure(pinned.summary.pin === approval.pin && live())
      if (options.simulated) ensure(runtime.dispatch, 'Simulations require an offline worker')
      candidate = await preview(repo, pinned, approval.pin, runtime.transport, runtime.dispatch, signal)
      cleanHead(repo, s.base)
    } catch {
      candidate = undefined
    }
    if (failed || stop.signal.aborted) return
    const result = candidate && live()
      ? { status: 'review' as const, previewId: candidate.runId, patchHash: candidate.patchHash }
      : { status: signal.aborted ? 'interrupted' as const : 'blocked' as const }
    record({ type: 'issue_result', issue: number, result })
  }
  let notified = false
  async function pending() {
    const denial = view.active?.denial
    if (!denial || view.active?.retry || stop.signal.aborted) return
    if (!options.simulated && !notified) {
      console.warn('Tirion quota paused. Balance unknown. Check provider dashboard. Watch', s.runId,
        'checkpoint', denial.role, 'estimated renewal', new Date(denial.reset).toISOString())
      notified = true
    }
    const reason = denial.reset >= s.deadline ? 'outside_window' : !view.remaining ? 'invocation_cap' :
      s.deadline - Math.max(now(), denial.reset) < reserve ? 'insufficient_time' : undefined
    if (reason) record({ type: 'outcome', result: { ...review, reason } })
    else if (options.simulated && now() >= denial.reset && live()) {
      record({ type: 'quota_retry', attemptId: randomUUID() })
      if (!stop.signal.aborted) await repair(false, true)
    }
  }
  try {
    if (view.pendingIssue) {
      record({ type: 'issue_result', issue: view.pendingIssue.issue, result: { status: 'interrupted' } })
    }
    if (view.active && (!view.active.denial || view.active.retry)) await repair(false)
    while (live()) {
      if (now() >= view.next) {
        record({ type: 'poll' })
        if (!live()) break
        const poll = AbortSignal.any([signal, AbortSignal.timeout(90_000)])
        const result = await observe(view.rotation, (url, init) => {
          ensure(live())
          return runtime.transport(url, init)
        }, poll, now,
          until => record({ type: 'backoff', until }))
        if (!live()) break
        record({ type: 'observed', result })
      }
      if (view.eligible && live() && s.deadline - now() > reserve) await repairIssue(view.eligible)
      if (view.slot && s.deadline - now() >= reserve) {
        record({ type: 'planning' })
        let rules
        try { rules = await worker.plan(s.base, signal) } catch {
          if (!live()) break
          record({ type: 'plan_blocked' })
          continue
        }
        if (!live()) break
        const rule = rules[0]
        if (!rule) record({ type: 'empty' })
        else if (view.claims.some(c => c.rule === rule) || s.deadline - now() < reserve) record({ type: 'plan_blocked' })
        else {
          record({ type: 'intent', rule })
          await repair(true)
        }
      }
      await pending()
      // Never replay missed slots. Quota resets don't move the network cursor.
      const reset = !options.simulated || view.active?.retry ? Infinity : view.active?.denial?.reset ?? Infinity
      const delay = Math.min(60_000, Math.min(view.next, s.deadline, reset) - now())
      if (delay > 0 && live()) {
        try { await runtime.sleep(delay, signal) } catch (error) { if (!signal.aborted) throw error }
      }
    }
    ensure(!failed)
    if (now() >= s.deadline) await pending()
    if (view.status === 'running') record({ type: now() >= s.deadline ? 'finished' : 'paused' })
    return s
  } finally { clearHeartbeat() }
}

export async function runWatch(paths: Paths, cmd: Command, options: Options = {}) {
  ensure(process.version === 'v25.5.0')
  const start = cmd.action === 'start'
  if (start) {
    bounds(cmd)
    cleanHead(paths.repo, cmd.base)
  } else ensure(cmd.action === 'resume' && typeof cmd.runId === 'string' && uuid.test(cmd.runId))
  const runtime: Runtime = options.simulated ?? {
    now: Date.now, monotonic: () => performance.now(), transport: fetch, worker: local(paths),
    sleep: (ms, signal) => sleep(ms, undefined, { signal }),
    heartbeat(tick, ms) {
      const timer = setInterval(tick, ms)
      return () => clearInterval(timer)
    }
  }
  const root = directory(join(directory(paths.data, start), 'night-watch'), start)
  const rootDir = directory(join(root, 'omega'), start)
  const owner = await defineHarness({ name: 'nightfix-watch', rootDir, sandbox: 'local' }).start()
  try {
    const agent = owner.defineAgentProcess({ name: 'night-scheduler', async main(ctx) {
      const signal = options.signal ? AbortSignal.any([ctx.signal, options.signal]) : ctx.signal
      const state = admit(root, cmd, options.simulated ? 'simulated' : 'actual', runtime.now())
      // A deferred job rechecks the clean pin under the shift lock. A dirty
      // checkout must stop that retry, not the remaining remote observations.
      if (!start && !replay(state).active?.denial) cleanHead(paths.repo, state.base)
      return schedule(paths.repo, root, state, ctx.processId, signal, runtime, options)
    } })
    const result = await agent.start()
    if (result.error) throw result.error
    ensure(result.record.status === 'stopped' && result.value)
    return result.value
  } finally { await owner.stop() }
}
