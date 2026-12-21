export type Zone = 'IST' | 'UTC'
const zones = { IST: 'Asia/Kolkata', UTC: 'UTC' }
const clocks = (seconds: boolean) => Object.fromEntries(Object.entries(zones).map(([zone, timeZone]) =>
  [zone, new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit',
    second: seconds ? '2-digit' : undefined, hourCycle: 'h23' })]))
const full = clocks(true), short = clocks(false)
export function clock(ms: number, zone: Zone, seconds = true) {
  return (seconds ? full : short)[zone].format(ms)
}
export function dates(start: number, end: number, zone: Zone) {
  return new Intl.DateTimeFormat('en-US', { timeZone: zones[zone], month: 'short', day: 'numeric', year: 'numeric' })
    .formatRange(start, end)
}
export function timestamp(ms: number, zone: Zone) {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: zones[zone], month: 'short', day: 'numeric' })
  return `${day.format(ms)} · ${clock(ms, zone)}`
}
export function duration(ms: number) {
  const hours = Math.floor(ms / 3600000), minutes = Math.floor(ms / 60000) % 60, seconds = ms % 60000 / 1000
  return [hours && `${hours}h`, minutes && `${minutes}m`, seconds && `${seconds}s`].filter(Boolean).join(' ') || '0s'
}

export type Repair = {
  start: number; end: number; rule: string; receipts: number; hash: string | null
  status: 'local_verified' | 'rejected' | 'review' | 'expired'
}
export type Gate = {
  pr: number; sha: string; checked: number; quality: 'OK' | 'ERROR' | 'Unavailable'; count: number | null
}
type Triage = { issue: number; draft: number | null; at: number }
type History = { at: number; type: string; detail: string }
const periods = ['active', 'unchanged', 'idle', 'unavailable'] as const
type Period = typeof periods[number]
export type Poll = { start: number; end: number; period: Period; gate?: Gate }

function requireFact(condition: unknown): asserts condition {
  if (!condition) throw new Error('Inconsistent watch evidence')
}
function record(value: unknown): asserts value is Record<string, unknown> {
  requireFact(value && typeof value === 'object' && !Array.isArray(value))
}
function count(n: unknown): asserts n is number {
  requireFact(typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
}
function time(value: unknown) {
  requireFact(typeof value === 'string')
  const ms = Date.parse(value)
  requireFact(Number.isFinite(ms) && new Date(ms).toISOString() === value)
  return ms
}
function revision(sha: unknown): asserts sha is string {
  requireFact(typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha))
}
function readGate(value: unknown, checked: number): Gate {
  record(value)
  const { pr, sha, quality, count: findings, error } = value
  count(pr)
  requireFact(pr > 0)
  revision(sha)
  if (typeof error === 'string' && error && quality === undefined) {
    return { pr, sha, checked, quality: 'Unavailable', count: null }
  }
  requireFact(error === undefined && (quality === 'OK' || quality === 'ERROR'))
  count(findings)
  return { pr, sha, checked, quality, count: findings }
}

function readRepair(intent: Record<string, unknown>, outcome: Record<string, unknown>): Repair {
  const { localRule: rule } = intent
  const { local: status, patchHash: hash, verifiedReceipts: receipts } = outcome
  requireFact(typeof rule === 'string' && rule.trim())
  count(receipts)
  requireFact(receipts <= 5)
  if (status === 'local_verified') {
    requireFact(receipts === 5 && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))
  } else {
    requireFact((status === 'rejected' || status === 'review' || status === 'expired') && hash === null)
    if (status === 'rejected') requireFact(receipts === 4)
  }
  return { start: time(intent.at), end: time(outcome.at), rule, receipts, hash, status }
}

// This dashboard supports a finished, uninterrupted watch. Never infer missing
// boundaries or treat a gap, restart or unknown recovery event as scheduled wait.
function buildReport(data: unknown) {
  record(data)
  const { runId, base, timing, observations, timeline, maxRepairs } = data
  requireFact(data.schema === 'night-watch-1' && data.mode === 'actual' && data.status === 'finished' && data.incompletePoll === false)
  requireFact(typeof runId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(runId))
  revision(base)
  count(maxRepairs)
  record(timing)
  record(observations)
  requireFact(Array.isArray(timeline) && timeline.length > 0)
  const start = time(data.startedAt), end = time(data.deadline), monitored = end - start
  requireFact(monitored > 0 && timing.elapsedMs === monitored && timing.monitoredMs === monitored &&
    timing.longestContinuousMs === monitored && timing.restarts === 0 && timing.gapMs === 0)
  requireFact(Array.isArray(timing.segments) && timing.segments.length === 1)
  const segment: unknown = timing.segments[0]
  record(segment)
  requireFact(segment.from === data.startedAt && segment.to === data.deadline && segment.ms === monitored && segment.reason === 'start')

  const events: History[] = [], polls: Poll[] = [], repairs: Repair[] = [], triage: Triage[] = []
  const latest = new Map<number, Gate>()
  const totals = { idle: 0, active: 0, unchanged: 0, unavailable: 0 }
  let local = 0, polling = 0, planning = 0
  let i = 0
  const rows: unknown[] = timeline
  function take(type: string) {
    const event = rows[i++]
    record(event)
    const at = time(event.at)
    requireFact(event.type === type && at >= (events.at(-1)?.at ?? start) && at <= end)
    const row = { at, type, detail: '' }
    events.push(row)
    return { event, row, at }
  }
  const first = take('segment')
  requireFact(first.at === start)
  first.row.detail = 'Watch started'
  while (i < timeline.length - 1) {
    const poll = take('poll')
    const { event, row, at } = take('observed')
    const { period, triage: changes } = event
    requireFact(period === 'active' || period === 'unchanged' || period === 'idle' || period === 'unavailable')
    totals[period]++
    const gate = event.gate === undefined ? undefined : readGate(event.gate, at)
    requireFact(gate || event.pulls === 0 || period === 'unavailable')
    if (gate) latest.set(gate.pr, gate)
    requireFact(Array.isArray(changes))
    const notes: string[] = []
    for (const change of changes as unknown[]) {
      record(change)
      const { issue, draft } = change
      count(issue)
      if (draft !== null) count(draft)
      requireFact(issue > 0 && draft !== 0)
      triage.push({ issue, draft, at })
      notes.push(`Issue #${issue}${draft ? ` · draft #${draft}` : ''}`)
    }
    polling += at - poll.at
    polls.push({ start: poll.at, end: at, period, gate })
    poll.row.detail = `Poll ${polls.length} · ${duration(at - poll.at)}`
    row.detail = [period, gate && `PR #${gate.pr} · ${gate.quality} · ${gate.sha.slice(0, 8)}`, ...notes].filter(Boolean).join(' · ')
    if (timeline[i]?.type !== 'planning') continue
    const plan = take('planning')
    const intent = take('intent')
    const outcome = take('outcome')
    const repair = readRepair(intent.event, outcome.event)
    requireFact(!repairs.some(r => r.rule === repair.rule) && repairs.length < maxRepairs)
    repairs.push(repair)
    planning += intent.at - plan.at
    local += repair.end - repair.start
    plan.row.detail = `Local case selection · ${duration(intent.at - plan.at)}`
    intent.row.detail = `Rule ${repair.rule} · local repair started`
    outcome.row.detail = `Rule ${repair.rule} · ${repair.status.replace('_', ' ')} · ${repair.receipts} receipts`
  }
  const last = take('finished')
  requireFact(last.at === end && polls.length > 0)
  last.row.detail = 'Watch finished'
  const wait = monitored - polling - planning - local
  requireFact(timing.waitMs === wait && timing.localMs === local && timing.requestMs === polling && timing.planMs === planning)
  for (const period of periods) requireFact(observations[period] === totals[period])
  const gates = [...latest.values()].sort((a, b) => a.pr - b.pr)
  const verified = repairs.filter(r => r.status === 'local_verified').length
  return { runId, base, start, end, monitored, gaps: timing.gapMs, local, planning, polling, wait,
    totals, polls, events, repairs, verified, gates, triage }
}

export type Report = ReturnType<typeof buildReport>
export function readReport(json: string): Report | null {
  try {
    return buildReport(JSON.parse(json))
  } catch {
    return null
  }
}
