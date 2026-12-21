import { randomUUID } from 'node:crypto'
import { linkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { atomic, directory, ensure, runPath } from '../../omega-tirion/storage.ts'
import type { Gate, Issue, Observation, Pull } from './observe.ts'
import { load, replay, type State } from './state.ts'

const utc = (at: number) => new Date(at).toISOString()
export function readWatch(data: string, id: string) {
  return load(runPath(join(directory(data), 'night-watch'), id))
}

function timing(s: State) {
  let last = s.startedAt, local = false, planning = false, polling = false, restarts = -1
  let gapMs = 0, waitMs = 0, localMs = 0, planMs = 0, requestMs = 0
  const segments: { from: string, to: string, ms: number, reason: string }[] = []
  for (const e of s.events) {
    const ms = e.at - last
    if (e.type === 'segment') { planning = polling = false; restarts++ }
    if (e.gap) {
      gapMs += ms
      segments.push({ from: utc(e.at), to: utc(e.at), ms: 0,
        reason: e.type === 'segment' ? restarts ? 'manual_restart' : 'start' : 'discontinuity' })
    } else {
      const segment = segments.at(-1)!
      segment.ms += ms
      segment.to = utc(e.at)
      if (local) localMs += ms
      else if (planning) planMs += ms
      else if (polling) requestMs += ms
      else waitMs += ms
    }
    if (e.type === 'planning') planning = true
    if (e.type === 'intent' || e.type === 'empty' || e.type === 'plan_blocked') planning = false
    if (e.type === 'issue_intent' || e.type === 'intent' || e.type === 'quota_retry') local = true
    if (e.type === 'issue_result' || e.type === 'outcome' || e.type === 'quota_denied') local = false
    if (e.type === 'poll') polling = true
    if (e.type === 'observed') polling = false
    last = e.at
  }
  return { elapsedMs: last - s.startedAt, monitoredMs: localMs + planMs + requestMs + waitMs, localMs, planMs, requestMs, waitMs,
    gapMs, restarts, longestContinuousMs: Math.max(...segments.map(x => x.ms)), segments }
}

function action(gate: Gate) {
  if ('error' in gate) return 'recheck_analysis'
  return gate.quality === 'ERROR' ? 'review_failed_rules' : 'review_head_only'
}

// Only compact scalar facts enter the timeline. Never serialize a server row,
// private receipt, error message or a state event into the export.
function history() {
  let issues = new Map<number, Issue>(), pulls = new Map<number, Pull>()
  const quality = new Map<number, string>(), lastGate = new Map<number, { at: string, gate: Gate }>()
  const totals = { idle: 0, active: 0, unchanged: 0, unavailable: 0 }
  const updates: string[] = []
  let last: Observation | undefined
  function scan(at: string, o: Observation) {
    const { github, sonar, gate } = o
    const ready = Array.isArray(o.pulls) && Array.isArray(o.issues) && !(gate && 'error' in gate)
    const before = pulls
    if (Array.isArray(o.pulls)) pulls = new Map(o.pulls.map(p => [p.number, p]))
    const headChanges = Array.isArray(o.pulls) ? o.pulls.filter(p => before.get(p.number)?.sha !== p.sha)
      .map(p => ({ pr: p.number, sha: p.sha, change: before.has(p.number) ? 'changed' : 'new' })) : []
    const closedPRs = [...before.keys()].filter(n => !pulls.has(n))
    for (const n of closedPRs) { lastGate.delete(n); quality.delete(n) }
    const previous = issues
    if (Array.isArray(o.issues)) issues = new Map(o.issues.map(i => [i.number, i]))
    const closedIssues = [...previous.keys()].filter(n => !issues.has(n))
    const coverage = (rows: Map<number, Pull>, n: number) => [...rows.values()].find(p => p.covers === n)?.number
    const triage = [...issues.values()].flatMap(i => {
      const prior = previous.get(i.number), draft = coverage(pulls, i.number)
      if (prior?.updated === i.updated && prior.priority === i.priority && coverage(before, i.number) === draft) return []
      return [{ issue: i.number, priority: i.priority, change: prior ? 'changed' : 'new',
        draft: Array.isArray(o.pulls) ? draft ?? null : null,
        action: !Array.isArray(o.pulls) ? 'check_coverage' : draft ? 'review_draft' : 'triage' }]
    })
    let transition = 'none'
    if (gate) {
      lastGate.set(gate.number, { at, gate })
      if ('quality' in gate) {
        const prior = quality.get(gate.number)
        if (prior !== gate.quality) {
          transition = gate.quality === 'ERROR' ? 'newly_failing' : prior ? 'recovered' : 'first_ok'
          updates.push(`${at} PR #${gate.number} ${transition} ${gate.rules.join(', ')}`)
        }
        quality.set(gate.number, gate.quality)
      }
    }
    const changed = triage.length || closedIssues.length || headChanges.length || closedPRs.length || transition !== 'none'
    const period = !ready ? 'unavailable' : changed ? 'active' : !pulls.size && !issues.size ? 'idle' : 'unchanged'
    totals[period]++
    last = o
    return { at, type: 'observed', period, github, sonar, triage, closedIssues, headChanges, closedPRs,
      issues: Array.isArray(o.issues) ? o.issues.length : o.issues, pulls: Array.isArray(o.pulls) ? o.pulls.length : o.pulls,
      gate: gate && { pr: gate.number, sha: gate.sha, action: action(gate), transition,
        ...('error' in gate ? { error: gate.error } : { quality: gate.quality, analyzed: utc(gate.analyzed),
          count: gate.count, rules: gate.rules.map(r => r.split(':')[1]) }) } }
  }
  function morning() {
    const lines = [...updates]
    if (!last) lines.push('No completed observation.')
    if (last && !Array.isArray(last.issues)) lines.push(`Issues unavailable: ${last.issues}. Recheck last known queue.`)
    if (last && !Array.isArray(last.pulls)) lines.push(`PRs unavailable: ${last.pulls}. Recheck heads and coverage.`)
    for (const issue of issues.values()) {
      const draft = [...pulls.values()].find(p => p.covers === issue.number)
      const advice = !Array.isArray(last?.pulls) ? 'check coverage' : draft ? `review draft #${draft.number}` : 'triage'
      lines.push(`P${issue.priority} issue #${issue.number}: ${advice}.`)
    }
    for (const p of pulls.values()) {
      const prior = lastGate.get(p.number), gate = prior?.gate
      const status = !gate || gate.sha !== p.sha ? 'not inspected; recheck' :
        `${prior.at} ${'error' in gate ? gate.error : `${gate.quality} (${gate.count} findings) ${gate.rules.join(', ')}`} ${action(gate)}`
      lines.push(`PR #${p.number} ${p.sha}: ${status}.`)
    }
    return lines
  }
  return { scan, totals, morning }
}

function project(s: State) {
  const { status, next, polling } = replay(s)
  const remote = history()
  const timeline: object[] = []
  for (const e of s.events) {
    const at = utc(e.at), type = e.type
    if (e.gap && type !== 'segment') timeline.push({ at, type: 'gap' })
    switch (e.type) {
      case 'issue_intent': timeline.push({ at, type, issue: e.issue }); break
      case 'issue_result': timeline.push({ at, type, issue: e.issue, status: e.result.status,
        patchHash: e.result.status === 'review' ? e.result.patchHash : null }); break
      case 'observed': timeline.push(remote.scan(at, e.result)); break
      case 'intent': timeline.push({ at, type, localRule: e.rule }); break
      case 'backoff': timeline.push({ at, type, until: utc(e.until) }); break
      case 'outcome': timeline.push({ at, type, local: e.result.status, patchHash: e.result.patchHash,
        verifiedReceipts: e.result.receipts.length }); break
      case 'quota_denied': case 'quota_retry': case 'pulse': case 'child': break
      default: timeline.push({ at, type })
    }
  }
  const { mode, runId, base, maxRepairs, startedAt, deadline } = s
  const evidence = { schema: 'night-watch-1', mode, runId, base, maxRepairs, status, startedAt: utc(startedAt),
    deadline: utc(deadline), nextPoll: utc(next), incompletePoll: polling, timing: timing(s), observations: remote.totals, timeline }
  return { evidence, remote }
}

export function report(s: State, detailed = true) {
  const { evidence, remote } = project(s)
  const { claims, remaining, attempts } = replay(s)
  const { idle, active, unavailable, unchanged } = evidence.observations
  const { monitoredMs, longestContinuousMs, gapMs, restarts } = evidence.timing
  const lines = [`${s.mode} watch ${s.runId}: ${evidence.status}. Remote gates cover only the indicated PR heads.`,
    `Observed ${monitoredMs} ms; longest segment ${longestContinuousMs} ms; gaps ${gapMs} ms; manual restarts ${restarts}.`,
    `Polls: ${active} changed, ${unchanged} unchanged, ${idle} idle, ${unavailable} unavailable.`,
    ...remote.morning(), s.approvals ? 'Issue previews are local and require review.' : 'Local witnesses only; no GitHub issue or remote verification implied.']
  if (evidence.incompletePoll) lines.push('Interrupted observation; recheck services before relying on earlier results.')
  const quota = claims.flatMap(({ rule, denial, retry, outcome }) => {
    if (!denial) return []
    const status = retry ? outcome?.status === 'local_verified' ? 'recovered' : outcome ? 'retry_failed' : 'retry_intent' :
      outcome ? 'deferred_for_review' : 'waiting'
    const denied = s.events.find(e => e.type === 'quota_denied' && e.denial === denial)!
    const intent = retry && s.events.find(e => e.type === 'quota_retry' && e.attemptId === retry.attemptId)
    return [{ rule, role: denial.role, deniedUTC: utc(denied.at), resetUTC: utc(denial.reset), status,
      retryIntentUTC: intent && utc(intent.at), retriesReserved: Number(!!retry), reason: outcome?.reason }]
  })
  for (const q of quota) lines.push(`${q.rule}: ${q.role} quota denied ${q.deniedUTC}; reset ${q.resetUTC}; ` +
    `${q.retryIntentUTC ? `retry intent ${q.retryIntentUTC}` : 'no retry reserved'}; ${q.status}.`)
  for (const claim of claims) lines.push(`${claim.rule}: ${claim.outcome?.status ?? (claim.denial && !claim.retry ? 'waiting' : 'unresolved; review before retry')}; ` +
    `shift ${claim.shiftId ?? 'unknown'}${claim.outcome?.reason ? `; ${claim.outcome.reason}` : ''}` +
    `${claim.outcome?.patchHash ? `; review patch ${claim.outcome.patchHash}` : ''}.`)
  if (s.approvals) {
    for (const a of s.approvals) {
      const attempt = attempts.find(t => t.issue === a.issue)
      const result = attempt?.result
      const label = result?.status ?? (attempt ? 'unresolved' : 'not attempted')
      lines.push(`Issue #${a.issue} ${label}` + (result?.status === 'review' ? ` in preview ${result.previewId}` : ''))
    }
  } else if (!s.maxRepairs) lines.push('Monitoring only; model budget zero.')
  else if (s.events.some(e => e.type === 'empty')) lines.push('Local queue drained.')
  else if (s.events.some(e => e.type === 'plan_blocked')) lines.push('Local plan blocked; check checkout and existing claims.')
  else if (claims.length === s.maxRepairs) lines.push('Local repair cap reached.')
  else if (remaining < 3) lines.push('Insufficient invocation budget for another repair.')
  else if (evidence.status === 'finished') lines.push('Insufficient time or unsafe to start another local job.')
  return { ...evidence, ...(s.approvals ? { attempts } : {}), quota, unreservedInvocations: remaining, claims: claims.map(c => ({ ...c, at: utc(c.at) })),
    summary: detailed ? lines : undefined, timeline: detailed ? evidence.timeline : undefined }
}

export function exportWatch(data: string, runs: string, id: string) {
  const { evidence } = project(readWatch(data, id))
  ensure(evidence.mode === 'actual' && evidence.status === 'finished')
  const dir = directory(join(directory(runs, true), 'public'), true)
  const staging = join(dir, `${randomUUID()}.tmp`)
  atomic(staging, JSON.stringify(evidence, null, 2) + '\n')
  // link is create-only, even against a concurrent exporter or dangling symlink.
  try { linkSync(staging, join(dir, `${id}.json`)) } finally { unlinkSync(staging) }
}
