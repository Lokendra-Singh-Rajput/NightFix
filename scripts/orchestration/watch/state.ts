import { basename, join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { atomic, ensure, hash, read, uuid } from '../../omega-tirion/storage.ts'
import { omegaId } from '../../surgeon/handoff.ts'
import { failures as workerFailures, maxWait, validateDeferred, type Deferred, type Failure, type Retry } from '../github/quota.ts'
import { positive, sha } from '../github/scout.ts'
import { candidates, type Mode } from '../shift/state.ts'
import { stages, type Stage } from '../stages.ts'
import { failures, interval, pages, Rotation, type Observation } from './observe.ts'

export type Rule = typeof candidates[number]['rule']
export type Approval = { issue: number, pin: string }
type PreviewResult = { status: 'review', previewId: string, patchHash: string } | { status: 'blocked' | 'interrupted' }
type Attempt = { issue: number, result?: PreviewResult }
export type Start = { action: 'start', base: string, minutes: number, maxRepairs: number, approvals?: Approval[] }
export const reserve = 17 * 60_000
export type Outcome = {
  reason?: Failure | 'invocation_cap' | 'outside_window' | 'insufficient_time' | 'invalid_evidence' | 'missing_child' | 'preview_failed'
  status: 'local_verified' | 'rejected' | 'review' | 'expired', patchHash: string | null, previewId: string | null,
  receipts: { stage: Stage, stageId: string, receiptHash: string, checkpointId: string }[]
}
export type Change =
  { type: 'issue_intent', issue: number } | { type: 'issue_result', issue: number, result: PreviewResult } | { type: 'segment', processId: string } | { type: 'poll' | 'pulse' | 'paused' | 'finished' | 'clock_error' } |
  { type: 'backoff', until: number } | { type: 'observed', result: Observation } |
  { type: 'planning' | 'empty' | 'plan_blocked' } | { type: 'intent', rule: Rule } | { type: 'child', shiftId: string } |
  { type: 'quota_denied', denial: Deferred } | { type: 'quota_retry', attemptId: string } |
  { type: 'outcome', result: Outcome }
export type Event = Change & { at: number, gap: boolean }
export type State = Omit<Start, 'action'> & {
  schema: 1, runId: string, mode: Mode, startedAt: number, deadline: number, events: Event[]
}
export type Claim = { rule: Rule, at: number, shiftId?: string, denial?: Deferred, retry?: Retry, outcome?: Outcome }
const id = (v: string) => typeof v === 'string' && uuid.test(v)
const digest = (v: string) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
function time(n: number) { positive(n); ensure(n <= 8.64e15) }
function count(n: number, max: number) { ensure(Number.isSafeInteger(n) && n >= 0 && n <= max) }

export function bounds({ base, minutes, maxRepairs, approvals }: Omit<Start, 'action'>) {
  sha(base)
  positive(minutes)
  ensure(minutes <= 420)
  count(maxRepairs, 5)
  if (approvals !== undefined) {
    ensure(Array.isArray(approvals) && approvals.length === maxRepairs && maxRepairs > 0 && minutes >= 18)
    for (const a of approvals) {
      positive(a.issue)
      ensure(digest(a.pin) && same(a, { issue: a.issue, pin: a.pin }))
    }
    ensure(new Set(approvals.map(a => a.issue)).size === maxRepairs)
    ensure(new Set(approvals.map(a => a.pin)).size === maxRepairs)
  }
}

function validateObservation(o: Observation, rotation: Rotation) {
  const { issues, pulls, gate, github, sonar } = o
  ensure(same(o, { issues, pulls, gate, github, sonar }))
  count(github, 6)
  count(sonar, 7)
  const ids = new Set<number>()
  if (Array.isArray(issues)) {
    ensure(issues.length < pages * 100)
    for (const row of issues) {
      const { number, updated, priority } = row
      positive(number)
      time(updated)
      ensure(!ids.has(number) && [1, 2, 3].includes(priority) && same(row, { number, updated, priority }))
      ids.add(number)
    }
  } else ensure(failures.includes(issues))
  if (Array.isArray(pulls)) {
    ensure(pulls.length < pages * 100)
    for (const row of pulls) {
      positive(row.number)
      sha(row.sha)
      if (row.covers !== null) positive(row.covers)
      ensure(!ids.has(row.number) && same(row, { number: row.number, sha: row.sha, covers: row.covers }))
      ids.add(row.number)
    }
  } else ensure(failures.includes(pulls))
  const selected = Array.isArray(pulls) && rotation.select(pulls)
  if (!selected) { ensure(gate === null); return }
  const { number, sha: head } = selected
  ensure(gate && gate.number === number && gate.sha === head)
  if ('error' in gate) ensure(failures.includes(gate.error) && same(gate, { number, sha: head, error: gate.error }))
  else {
    const { quality, analyzed, count: total, rules } = gate
    time(analyzed)
    count(total, 500)
    ensure(github >= 3 && sonar >= 3 && (quality === 'OK' || quality === 'ERROR') &&
      Array.isArray(rules) && rules.length <= total && !!rules.length === !!total && new Set(rules).size === rules.length &&
      rules.every(r => typeof r === 'string' && /^[a-z][a-z0-9-]{0,31}:S[1-9]\d{0,7}$/.test(r)) &&
      same(gate, { number, sha: head, quality, analyzed, count: total, rules }))
  }
}

function validateOutcome(o: Outcome, claim: Claim) {
  const { status, previewId, patchHash, receipts } = o
  const reason = o.reason
  if (reason !== undefined) ensure(status === 'review' && [...workerFailures,
    'invocation_cap', 'outside_window', 'insufficient_time', 'invalid_evidence', 'missing_child', 'preview_failed'].includes(reason))
  if (claim.denial && !claim.retry) ensure(status === 'review' && reason)
  ensure(same(o, { status, previewId, patchHash, receipts, ...(reason ? { reason } : {}) }) && Array.isArray(receipts) && receipts.length <= stages.length)
  ensure(['local_verified', 'rejected', 'review', 'expired'].includes(status) && (claim.shiftId || status === 'review'))
  ensure(previewId === null ? !receipts.length : claim.shiftId && id(previewId))
  ensure(status === 'local_verified' ? receipts.length === 5 && patchHash && digest(patchHash) : patchHash === null)
  if (status === 'rejected') ensure(receipts.length === 4)
  for (const [index, row] of receipts.entries()) {
    const { stage, stageId, receiptHash, checkpointId } = row
    ensure(stage === stages[index] && id(stageId) && digest(receiptHash) && typeof checkpointId === 'string' &&
      checkpointId.startsWith('workflow_checkpoint_') && id(checkpointId.slice('workflow_checkpoint_'.length)) &&
      same(row, { stage, stageId, receiptHash, checkpointId }))
  }
}

// Replay is authoritative for admission, cursor, outstanding intent and cap.
export function replay(s: State) {
  bounds(s)
  const { schema, runId, mode, base, minutes, maxRepairs, startedAt, deadline, events } = s
  time(startedAt)
  time(deadline)
  ensure(schema === 1 && id(runId) && (mode === 'actual' || mode === 'simulated') &&
    deadline === startedAt + minutes * 60_000 && Array.isArray(events) && events.length <= 4096 &&
    events[0]?.type === 'segment' && events[0].at === startedAt &&
    same(s, { ...(s.approvals ? { approvals: s.approvals } : {}), schema, runId, mode, base, minutes, maxRepairs, startedAt, deadline, events }))
  let status: 'running' | 'paused' | 'finished' | 'clock_error' = 'running'
  let last = startedAt, next = startedAt, polling = false, planning = false, slot = false, stopped = false
  const rotation = new Rotation(), claims: Claim[] = [], ids = new Set([runId])
  const attempts: Attempt[] = []
  let pendingIssue: Attempt | undefined
  let eligible: Approval | undefined
  let active: Claim | undefined
  // Reserve all three role calls on intent (even for a lost response), plus
  // one extra call per retry. Never borrow from an already admitted repair.
  let remaining = maxRepairs * 3
  for (const event of events) {
    const { type, at, gap } = event
    const stamp = { type, at, gap }
    time(at)
    ensure(at >= last && typeof gap === 'boolean' && (gap || at - last <= 65_000) &&
      (status === 'running' || (status === 'paused' && type === 'segment')))
    last = at
    switch (type) {
      case 'segment': {
        const { processId } = event
        ensure(gap && omegaId(processId, 'agent_process_') && !ids.has(processId) && same(event, { ...stamp, processId }))
        ids.add(processId)
        eligible = undefined
        status = 'running'
        polling = planning = false
        break
      }
      case 'pulse': ensure(same(event, stamp)); break
      case 'poll':
        ensure(!pendingIssue && (!active || (active.denial && !active.retry)) && !planning && !polling && at >= next && at < deadline && same(event, stamp))
        eligible = undefined
        polling = true
        slot = false
        next = at + interval // reserve before the first GET, even on a lost response
        break
      case 'backoff':
        time(event.until)
        ensure(polling && event.until > at && same(event, { ...stamp, until: event.until }))
        next = Math.max(next, event.until)
        break
      case 'observed':
        ensure(polling && at <= deadline && same(event, { ...stamp, result: event.result }))
        validateObservation(event.result, rotation)
        polling = false
        if (s.approvals && !stopped && !pendingIssue && remaining >= 3) {
          const { issues, pulls, gate } = event.result
          if (Array.isArray(issues) && Array.isArray(pulls) && !(gate && 'error' in gate && gate.error === 'rate_limited')) {
            eligible = s.approvals.find(a => !attempts.some(t => t.issue === a.issue) &&
              issues.some(i => i.number === a.issue) && !pulls.some(p => p.covers === a.issue))
          }
        }
        slot = !s.approvals && !active && !stopped && remaining >= 3 && claims.length < maxRepairs
        break
      case 'issue_intent':
        ensure(eligible && eligible.issue === event.issue && remaining >= 3 && deadline - at >= reserve &&
          same(event, { ...stamp, issue: event.issue }))
        pendingIssue = { issue: event.issue }
        attempts.push(pendingIssue)
        remaining -= 3
        eligible = undefined
        break
      case 'issue_result': {
        const { issue, result } = event
        ensure(pendingIssue && pendingIssue.issue === issue && same(event, { ...stamp, issue, result }))
        if (result.status === 'review') {
          const { previewId, patchHash } = result
          ensure(at < deadline && id(previewId) && !ids.has(previewId) && digest(patchHash) &&
            same(result, { status: 'review', previewId, patchHash }))
          ids.add(previewId)
        } else {
          ensure(['blocked','interrupted'].includes(result.status) && same(result, { status: result.status }))
          stopped = true
        }
        pendingIssue.result = result
        pendingIssue = undefined
        break
      }
      case 'planning':
        ensure(slot && !planning && !active && at < deadline && same(event, stamp))
        planning = true
        break
      case 'empty':
      case 'plan_blocked':
        ensure(planning && same(event, stamp))
        planning = false
        slot = false
        stopped = true
        break
      case 'intent':
        ensure(planning && slot && !active && at < deadline && candidates.some(c => c.rule === event.rule) &&
          !claims.some(c => c.rule === event.rule) && same(event, { ...stamp, rule: event.rule }))
        planning = slot = false
        ensure(remaining >= 3)
        remaining -= 3
        active = { rule: event.rule, at }
        claims.push(active)
        break
      case 'child':
        ensure(active && !active.shiftId && id(event.shiftId) && !ids.has(event.shiftId) && same(event, { ...stamp, shiftId: event.shiftId }))
        ids.add(event.shiftId)
        active.shiftId = event.shiftId
        break
      case 'quota_denied': {
        const { denial } = event
        validateDeferred(denial)
        ensure(active?.shiftId && !active.denial && !polling && denial.reset <= at + maxWait && same(event, { ...stamp, denial }))
        active.denial = denial
        break
      }
      case 'quota_retry': {
        const { attemptId } = event
        ensure(active?.denial && !active.retry && !polling && id(attemptId) && !ids.has(attemptId) &&
          remaining > 0 && at >= active.denial.reset && deadline - at >= 16 * 60_000 && same(event, { ...stamp, attemptId }))
        ids.add(attemptId)
        active.retry = { denial: active.denial, attemptId }
        remaining--
        break
      }
      case 'outcome':
        ensure(active && same(event, { ...stamp, result: event.result }))
        validateOutcome(event.result, active)
        active.outcome = event.result
        stopped = ['expired', 'review'].includes(event.result.status)
        active = undefined
        break
      case 'paused':
      case 'finished':
      case 'clock_error':
        ensure(same(event, stamp) && (type !== 'finished' || at >= deadline))
        status = type
        break
      default: ensure(false)
    }
  }
  return { status, attempts, eligible, pendingIssue, claims, active, next, last, rotation, slot, polling, remaining }
}

const limit = 8 * 1024 * 1024
export function load(dir: string): State {
  const text = read(join(dir, 'state.json'), limit)
  const { checksum, ...state } = JSON.parse(text)
  ensure(state.runId === basename(dir) && checksum === hash(JSON.stringify(state)) && text === JSON.stringify({ ...state, checksum }) + '\n')
  replay(state)
  return state
}

export function save(dir: string, s: State, event: Event) {
  const next = { ...s, events: [...s.events, event] }
  ensure(s.runId === basename(dir))
  const view = replay(next)
  const text = JSON.stringify({ ...next, checksum: hash(JSON.stringify(next)) }) + '\n'
  ensure(Buffer.byteLength(text) <= limit)
  atomic(join(dir, 'state.json'), text)
  s.events = next.events
  return view
}
