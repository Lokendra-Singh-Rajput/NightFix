import { basename, join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { atomic, ensure, hash, read, uuid } from '../../omega-tirion/storage.ts'
import { diagnostic, type Example } from '../github/diagnostic.ts'
import { failures, maxWait, validateDeferred, type Deferred, type Failure, type Retry } from '../github/quota.ts'
import { sha } from '../github/scout.ts'
import { stages, type Stage } from '../stages.ts'

export const candidates = ['build 1401', 'release 4032', 'job 14290', 'corporate limit', 'quota exceededx']
  .map(input => diagnostic.parse(input))
type Rule = Example['rule']
export type Limits = { maxJobs: number, maxMinutes: number }
export function limits({ maxJobs, maxMinutes }: Limits) {
  ensure(Number.isInteger(maxJobs) && maxJobs >= 1 && maxJobs <= 5 &&
    Number.isInteger(maxMinutes) && maxMinutes >= 1 && maxMinutes <= 420)
}

export type Mode = 'actual' | 'simulated'
type Checkpoint = { stage: Stage, stageId: string, receiptHash: string, checkpointId: string }
export type Change = { type: 'watch', watchId: string, until: number } |
  { type: 'deferred', denial: Deferred } | { type: 'retry', attemptId: string } |
  { type: 'resumed' | 'paused' | 'expired' | 'rejected' } |
  { type: 'intent', rule: Rule } | { type: 'child', childId: string } |
  ({ type: 'checkpoint' } & Checkpoint) | { type: 'local_verified', patchHash: string } |
  { type: 'review', reason: 'missing_child' | 'invalid_evidence' | 'preview_failed' | Failure }
export type State = Limits & {
  schema: 1, runId: string, base: string, mode: Mode, startedAt: number, deadline: number,
  rules: Rule[], events: (Change & { at: number })[]
}
type Job = { rule: Rule, denial?: Deferred, retry?: Retry, childId?: string, checkpoints: Checkpoint[], activeMs: number,
  status: 'pending' | 'in_progress' | 'local_verified' | 'rejected' | 'review', patchHash?: string }

function id(value: string) { return typeof value === 'string' && uuid.test(value) }
function digest(value: string) { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) }
function time(value: number) { return Number.isSafeInteger(value) && value > 0 && value <= 8.64e15 }

// Events, not editable counters or a cached report, are authoritative. Replay also
// validates the complete transition sequence before every atomic replacement.
export function replay(s: State) {
  limits(s)
  sha(s.base)
  const { schema, runId, mode, base, startedAt, deadline, maxJobs, maxMinutes, rules, events } = s
  ensure(same(s, { schema, runId, mode, base, startedAt, deadline, maxJobs, maxMinutes, rules, events }))
  ensure(schema === 1 && id(runId) && (mode === 'actual' || mode === 'simulated') && time(startedAt) &&
    time(deadline) && deadline === startedAt + maxMinutes * 60_000 && Array.isArray(events) && events.length <= 512)
  ensure(Array.isArray(rules) && rules.length > 0 && rules.length <= maxJobs &&
    same(rules, candidates.map(c => c.rule).filter(rule => rules.includes(rule))))
  const jobs: Job[] = rules.map(rule => ({ rule, status: 'pending', activeMs: 0, checkpoints: [] }))
  const ids = new Set([runId])
  let index = 0, last = startedAt
  let watch: { watchId: string, until: number } | undefined
  let attemptDeadline = deadline
  let status: 'running' | 'paused' | 'expired' | 'review' | 'drained' | 'deferred' = 'running'
  for (const event of events) {
    const { at, type } = event
    const job = jobs[index]
    ensure(job && time(at) && at >= last && (status === 'running' || (status === 'paused' && type === 'resumed') ||
      (status === 'deferred' && type === 'retry')))
    const active = job.status === 'in_progress'
    if (active && type !== 'resumed' && type !== 'retry') job.activeMs += at - last
    last = at
    switch (type) {
      case 'watch': {
        const { watchId, until } = event
        ensure(event === events[0] && maxJobs === 1 && maxMinutes === 16 && id(watchId) && time(until) &&
          until >= deadline && same(event, { type, at, watchId, until }))
        watch = { watchId, until }
        break
      }
      case 'deferred': {
        const { denial } = event
        validateDeferred(denial)
        ensure(watch && active && job.childId && !job.denial && at < deadline && denial.reset <= at + maxWait &&
          stages[job.checkpoints.length] === denial.role && same(event, { type, at, denial }))
        job.denial = denial
        status = 'deferred'
        break
      }
      case 'retry': {
        const { attemptId } = event
        attemptDeadline = at + 16 * 60_000
        ensure(watch && status === 'deferred' && job.denial && !job.retry && id(attemptId) && !ids.has(attemptId) &&
          at >= job.denial.reset && attemptDeadline <= watch.until && same(event, { type, at, attemptId }))
        ids.add(attemptId)
        job.retry = { denial: job.denial, attemptId }
        status = 'running'
        break
      }
      case 'resumed':
      case 'paused':
      case 'expired':
        ensure(same(event, { at, type }) && (type !== 'expired' || at >= attemptDeadline) && !(job.retry && type === 'resumed'))
        status = type === 'resumed' ? 'running' : type
        break
      case 'intent':
        ensure(!active && at < deadline && same(event, { at, type, rule: job.rule }))
        job.status = 'in_progress'
        break
      case 'child': {
        const { childId } = event
        ensure(active && !job.childId && id(childId) && !ids.has(childId) && same(event, { at, type, childId }))
        ids.add(childId)
        job.childId = childId
        break
      }
      case 'checkpoint': {
        const { stage, stageId, receiptHash, checkpointId } = event
        const link = { stage, stageId, receiptHash, checkpointId }
        ensure(job.childId && stage === stages[job.checkpoints.length] && typeof stage === 'string' &&
          id(stageId) && !ids.has(stageId) && digest(receiptHash) && typeof checkpointId === 'string' &&
          checkpointId.startsWith('workflow_checkpoint_') && id(checkpointId.slice('workflow_checkpoint_'.length)) &&
          !ids.has(checkpointId) && same(event, { at, type, ...link }))
        ids.add(stageId)
        ids.add(checkpointId)
        job.checkpoints.push(link)
        break
      }
      case 'local_verified':
      case 'rejected':
        if (type === 'local_verified') {
          const { patchHash } = event
          ensure(job.checkpoints.length === stages.length && digest(patchHash) && same(event, { at, type, patchHash }))
          job.patchHash = patchHash
        } else ensure(job.checkpoints.length === stages.length - 1 && same(event, { at, type }))
        job.status = type
        if (++index === jobs.length) status = 'drained'
        break
      case 'review': {
        const { reason } = event
        ensure(active && ['missing_child', 'invalid_evidence', 'preview_failed', ...failures].includes(reason) && same(event, { at, type, reason }))
        job.status = status = 'review'
        break
      }
      default: ensure(false)
    }
  }
  return { jobs, index, status, last, watch, attemptDeadline }
}

export function load(dir: string) {
  const raw = read(join(dir, 'state.json'), 256 * 1024)
  const { checksum, ...s } = JSON.parse(raw)
  ensure(s.runId === basename(dir) && checksum === hash(JSON.stringify(s)) && raw === JSON.stringify({ ...s, checksum }) + '\n')
  replay(s)
  return s as State
}

export function save(dir: string, s: State, event?: Change & { at: number }) {
  const next = event ? { ...s, events: [...s.events, event] } : s
  ensure(next.runId === basename(dir))
  replay(next)
  atomic(join(dir, 'state.json'), JSON.stringify({ ...next, checksum: hash(JSON.stringify(next)) }) + '\n')
  s.events = next.events
}
