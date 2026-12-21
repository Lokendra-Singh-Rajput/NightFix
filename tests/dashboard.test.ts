import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { clock, dates, duration, readReport, timestamp } from '../src/dashboard/report.ts'

const file = 'e4fb1274-31be-4154-a029-7190a635b96e.json'
const snapshot = readFileSync(`src/dashboard/${file}`)
const text = snapshot.toString('utf8')
const report = readReport(text)

test('the bundled JSON exactly matches the approved public watch export', () => {
  assert.deepEqual(snapshot, readFileSync(`runs/public/${file}`))
})

test('India time crosses midnight; UTC stays on the original date regardless of host time', () => {
  assert.ok(report)
  const { start, end } = report
  assert.equal(clock(start, 'IST'), '21:34:12')
  assert.equal(clock(end, 'IST'), '03:44:12')
  assert.equal(clock(start, 'UTC'), '16:04:12')
  assert.equal(clock(end, 'UTC', false), '22:14')
  assert.equal(timestamp(end, 'IST'), '21 Dec · 03:44:12')
  assert.equal(timestamp(end, 'UTC'), '20 Dec · 22:14:12')
  assert.match(dates(start, end, 'IST'), /Dec 20.*21, 2026/)
  assert.equal(dates(start, end, 'UTC'), 'Dec 20, 2026')
})

test('intervals account for all monitored time, with no extrapolated final poll', () => {
  assert.ok(report)
  assert.equal(report.events.length, 91)
  assert.equal(report.polls.length, 37)
  assert.deepEqual(report.totals, { active: 7, idle: 0, unchanged: 30, unavailable: 0 })
  assert.equal(report.monitored, 22_200_000)
  assert.equal(duration(report.monitored), '6h 10m')
  assert.equal(report.gaps, 0)
  assert.equal(report.polling, 94_326)
  assert.equal(report.planning, 21_688)
  assert.equal(report.wait, 20_745_586)
  assert.equal(report.local, 1_338_400)
  assert.equal(duration(report.local), '22m 18.4s')
  assert.equal(report.polls[0].end - report.polls[0].start, 2419)
  assert.equal(report.polls.at(-1)?.start, Date.parse('2026-12-20T22:04:12.459Z'))
})

test('ordered intent/outcome pairs preserve each digest, receipt count and duration', () => {
  assert.ok(report)
  assert.equal(report.verified, 5)
  assert.deepEqual(report.repairs.map(r => [r.rule, r.end - r.start, r.receipts, r.hash?.slice(0, 12)]), [
    ['401', 263569, 5, 'f0f4247074cc'], ['403', 260363, 5, 'c9bb6fb85810'],
    ['429', 261074, 5, 'de8e9fb2f025'], ['rate-limit', 263998, 5, '03709299fa5b'],
    ['quota-exceeded', 289396, 5, '0d8c0e7ba87e'],
  ])
  assert.equal(report.repairs[0].hash, 'f0f4247074cced92ea8dffa09b8f7a5af326df5bc9049de1583558cbb5b0a3d5')
  assert.equal(clock(report.repairs.at(-1)!.end, 'IST'), '22:19:05')
})

test('only the latest observed gate per PR, not analysis time, determines the result', () => {
  assert.ok(report)
  assert.deepEqual(report.gates.map(g => g.pr), [9, 10, 11, 12, 13, 14, 15])
  assert.equal(report.gates.filter(g => g.quality === 'OK' && g.count === 0).length, 7)
  assert.deepEqual(report.triage, [{ at: report.polls[0].end, issue: 8, draft: 10 }])
  const data = JSON.parse(text)
  const latest = data.timeline.at(-2)
  Object.assign(latest.gate, { quality: 'ERROR', count: 2, sha: 'f'.repeat(40) })
  assert.deepEqual(readReport(JSON.stringify(data))?.gates[1], {
    checked: Date.parse(latest.at), pr: 10, quality: 'ERROR', count: 2, sha: 'f'.repeat(40),
  })
  latest.gate = { pr: 10, sha: latest.gate.sha, error: 'timeout' }
  assert.equal(readReport(JSON.stringify(data))?.gates[1].quality, 'Unavailable')
})

test('unverified outcomes and absent triage do not produce success or coverage', () => {
  const data = JSON.parse(text)
  data.timeline[2].triage = []
  Object.assign(data.timeline[5], { local: 'rejected', patchHash: null, verifiedReceipts: 4 })
  const result = readReport(JSON.stringify(data))
  assert.equal(result?.verified, 4)
  assert.equal(result.repairs[0].hash, null)
  assert.deepEqual(result.triage, [])
})

test('missing, incomplete, inconsistent and malformed evidence fails closed', () => {
  for (const invalid of ['', 'null', '{', '[]', '{}']) assert.equal(readReport(invalid), null)
  const data = JSON.parse(text)
  for (const invalid of [{ timeline: [] }, { timeline: data.timeline.slice(0, -1) }, { incompletePoll: true },
    { observations: {} }, { timing: { ...data.timing, localMs: 0 } }, { status: 'running' }, { mode: 'simulated' },
    { base: 'HEAD' }, { startedAt: '2026-02-30T00:00:00.000Z' }]) {
    assert.equal(readReport(JSON.stringify({ ...data, ...invalid })), null)
  }
  for (const [index, invalid] of [
    [2, { gate: null }], [2, { gate: { ...data.timeline[2].gate, count: -1 } }], [2, { triage: [null] }],
    [4, { type: 'outcome' }], [5, { type: 'intent' }], [5, { at: data.startedAt }], [5, { verifiedReceipts: 4 }],
    [5, { patchHash: 'abc' }], [5, { local: 'unknown' }], [9, { localRule: '401' }],
  ] as const) {
    const copy = structuredClone(data)
    Object.assign(copy.timeline[index], invalid)
    assert.equal(readReport(JSON.stringify(copy)), null)
  }
})

import { summarize } from '../scripts/orchestration/issue/dashboard.ts'
import { hash } from '../scripts/omega-tirion/storage.ts'

test('issue summaries exclude private data and reject simulated, reordered or altered evidence', () => {
  const item = { issue: 7, id: 'private-run', pr: 9, head: 'e'.repeat(40), file: 'src/fixture.ts' }
  const order = ['scout','detective_intent','detective','reproducer_intent','reproducer','red','surgeon_intent','surgeon','review']
  const events = order.map((stage,i) => ({stage, at:new Date(1000*i).toISOString(), modelSteps:2,
    testHash:hash('test'), digest:hash('test'), patchHash:hash('patch'), path:item.file, sessionId:'private-session'}))
  const input = {events, runId:item.id, mode:'actual', base:'a'.repeat(40), issue:7, prompt:'private-text'}
  const project = (edits = {}, patch = 'patch') => summarize(JSON.stringify({...input,...edits}),patch,item)
  assert.doesNotMatch(JSON.stringify(project()),/private/)
  assert.throws(()=>project({mode:'simulated'}))
  assert.throws(()=>project({events:[...events].reverse()}))
  assert.throws(()=>project({},'altered'))
  events[8].testHash = hash('changed')
  assert.throws(()=>project())
})

test('published issue snapshots distinguish exact patches from related pull requests', () => {
  const issues = readFileSync('src/dashboard/issues.json','utf8')
  assert.doesNotMatch(issues,/sessionId|processId|runId|prompt|\.data|\/Users\//)
  const [guardian,scout] = JSON.parse(issues)
  assert.deepEqual([guardian.issue, guardian.pr, guardian.exact],[20,21,true])
  assert.deepEqual([scout.issue, scout.pr, scout.exact],[17,18,false])
  assert.equal(guardian.times[8]-guardian.times[0],49232)
  assert.equal(scout.times[8]-scout.times[0],77895)
})

test('recovery view uses the published interruption and the same test after resume', () => {
  const data = readFileSync('src/dashboard/recovery.json')
  const run = JSON.parse(data.toString('utf8'))
  assert.deepEqual(data, readFileSync('runs/public/8ee65954-a44a-4817-9605-960d7e922c1a.json'))
  const events = run.timeline.map((e: {type:string,stage?:string}) => [e.type,e.stage].join('/'))
  const kill = events.indexOf('process.killed/fix')
  const resume = events.indexOf('run.resumed/fix')
  assert.ok(events.includes('stage.completed/red'))
  assert.ok(events.indexOf('stage.completed/red') < kill && kill < resume && resume < events.indexOf('stage.completed/fix'))
  assert.equal(run.results.red.testHash, run.results.green.testHash)
  assert.equal(run.results.red.failed, 1)
  assert.equal(run.results.green.passed, 1)
})
