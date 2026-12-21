import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { project, sonar } from '../scripts/guardian/pr.ts'
import { hash } from '../scripts/omega-tirion/storage.ts'
import { api } from '../scripts/orchestration/github/scout.ts'
import { candidates } from '../scripts/orchestration/shift/state.ts'
import { stages } from '../scripts/orchestration/stages.ts'
import { parseArgs } from '../scripts/orchestration/watch/cli.ts'
import type { Local } from '../scripts/orchestration/watch/local.ts'
import { exportWatch, readWatch, report } from '../scripts/orchestration/watch/report.ts'
import { runWatch } from '../scripts/orchestration/watch/scheduler.ts'
import { save, type Outcome, type State } from '../scripts/orchestration/watch/state.ts'
import { repository } from '../scripts/scout/github.ts'

const epoch = Date.parse('2026-01-01T00:00:00Z'), minute = 60_000
const resume = (runId: string) => ({ action: 'resume', runId } as const)
const text = (file: string) => readFileSync(file, 'utf8')
const secret = 'private-body-do-not-run'
function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-watch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo'), data = join(repo, '.data'), runs = join(repo, 'runs')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: {
    PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Offline', GIT_COMMITTER_NAME: 'Offline',
    GIT_AUTHOR_EMAIL: 'offline@example.invalid', GIT_COMMITTER_EMAIL: 'offline@example.invalid'
  } }).trim()
  git('init', '-q')
  writeFileSync(join(repo, '.gitignore'), text('.gitignore'))
  git('add', '.gitignore')
  const base = git('commit-tree', git('write-tree'), '-m', 'synthetic')
  git('update-ref', 'HEAD', base)
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected live request'))
  t.after(() => assert.equal(network.mock.callCount(), 0))
  const cmd = { action: 'start' as const, base, minutes: 31, maxRepairs: 0 }
  const time = { wall: epoch, mono: 0 }
  let timer: { tick: () => void, ms: number, next: number } | undefined
  t.after(() => assert.equal(timer, undefined))
  const jump = (ms: number) => { time.wall += ms; time.mono += ms }
  function advance(ms: number) {
    const end = time.mono + ms
    while (timer && timer.next <= end) {
      jump(Math.max(0, timer.next - time.mono))
      timer.next = time.mono + timer.ms
      timer.tick()
    }
    jump(end - time.mono)
  }
  const file = (id: string) => join(data, 'night-watch', id, 'state.json')
  const calls: Request[] = []
  const control = { respond: (url: string): unknown => url.startsWith(api) ? [] : assert.fail('unexpected service') }
  const transport: typeof fetch = async (url, init) => {
    const request = new Request(url, init)
    calls.push(request)
    const value = control.respond(request.url)
    return value instanceof Response ? value : Response.json(value)
  }
  const workers: string[] = []
  const worker: Local = {
    async plan() { workers.push('plan'); return [] },
    async inspect() { workers.push('inspect'); assert.fail() },
    async run() { workers.push('run'); assert.fail() }
  }
  const simulated = { worker, transport, now: () => time.wall, monotonic: () => time.mono,
    heartbeat(tick: () => void, ms: number) {
      assert.equal(timer, undefined)
      assert.equal(ms, 30_000)
      timer = { tick, ms, next: time.mono + ms }
      return () => { timer = undefined }
    },
    sleep: async (ms: number) => { assert.ok(ms > 0 && ms <= minute); advance(ms) } }
  const paths = { repo, data }
  const run = (command: typeof cmd | ReturnType<typeof resume> = cmd, signal?: AbortSignal) =>
    runWatch(paths, command, { simulated, signal })
  return { paths, data, runs, git, cmd, calls, workers, simulated, run, time, advance, file, control, worker }
}

test('no implicit live start, only bounded commands with a full pin or original UUID', () => {
  const sha = 'a'.repeat(40), id = randomUUID()
  const args = ['start', '--base', sha, '--minutes', '420', '--max-repairs', '0']
  assert.equal(parseArgs([]).action, 'usage')
  assert.deepEqual(parseArgs(['plan', '--base', sha]), { action: 'plan', base: sha })
  assert.deepEqual(parseArgs(args), { action: 'start', base: sha, minutes: 420, maxRepairs: 0 })
  for (const action of ['status', 'resume', 'report', 'export']) assert.deepEqual(parseArgs([action, '--run-id', id]), { action, runId: id })
  for (const bad of [['start'], ['resume'], ['resume', '--run-id', '../' + id], ['plan', '--live'], args.slice(0, -2),
    args.with(2, 'short'), args.with(4, '0'), args.with(4, '421'), args.with(4, '1e2'), args.with(6, '6'),
    args.with(6, '-1'), [...args, '--simulate'], [...args, '--clock', '0']]) assert.throws(() => parseArgs(bad))
})

test('Omega owns a bounded zero-model watch through four empty polls; private mode and no simulated export', async t => {
  const f = fixture(t)
  const state = await f.run(), result = report(state)
  assert.equal(result.status, 'finished')
  assert.equal(result.mode, 'simulated')
  assert.equal(result.observations.idle, 4)
  assert.equal(result.timing.monitoredMs, 31 * minute)
  assert.equal(result.timing.localMs, 0)
  assert.equal(f.calls.length, 8)
  assert.deepEqual(f.workers, [])
  assert.equal(statSync(f.file(state.runId)).mode & 0o777, 0o600)
  assert.deepEqual(report(readWatch(f.data, state.runId)), result)
  assert.throws(() => exportWatch(f.data, f.runs, state.runId))
  assert.equal(existsSync(f.runs), false)
  await assert.rejects(f.run(resume(state.runId)))
})

const marker = randomUUID()
function pull(number: number, sha: string) {
  return { number, state: 'open', draft: true, title: secret,
    body: number === 1 ? `Regression for #12\n\nNightFix repair ${marker} ${'a'.repeat(64)}` : secret,
    head: { sha, repo: { full_name: repository }, ref: `nightfix/repair-${marker}` },
    base: { ref: 'main', sha: 'f'.repeat(40), repo: { full_name: repository } } }
}
function issue(number: number, labels: string[], updated_at = '2025-01-01T00:00:00Z') {
  return { number, state: 'open', title: secret, body: secret, labels, updated_at }
}

test('Scout deltas, draft coverage, priority then fair rotation, real Phase 4D failures, recovery and discovered-head mismatch', async t => {
  const f = fixture(t)
  let cycle = -1, selected = pull(1, '')
  const checked: number[] = []
  const open = () => [pull(1, (cycle ? 'b' : 'a').repeat(40)), pull(2, 'c'.repeat(40)), pull(3, 'd'.repeat(40))]
  f.control.respond = url => {
    if (url.startsWith(`${api}/issues?`)) {
      cycle++
      return [issue(9, cycle >= 2 ? ['enhancement'] : []), issue(12, ['bug']), { ...issue(1, ['bug']), pull_request: {} }]
    }
    if (url.startsWith(`${api}/pulls?`)) return open()
    if (url.startsWith(`${api}/pulls/`)) {
      const n = Number(url.split('/').at(-1))
      checked.push(n)
      selected = cycle === 4 ? pull(n, 'e'.repeat(40)) : open()[n - 1]
      return selected
    }
    if (url === sonar) return { pullRequests: [{ key: String(selected.number), branch: selected.head.ref, base: 'main',
      commit: { sha: selected.head.sha }, analysisDate: '2025-01-01T00:00:00Z', status: { qualityGateStatus: cycle ? 'OK' : 'ERROR' } }] }
    if (url.startsWith('https://sonarcloud.io/api/issues/search?')) return {
      paging: { total: 1, pageSize: 100, pageIndex: 1 }, issues: [{ project, key: 'private', component: `${project}:app.ts`,
        message: secret, rule: 'typescript:S123' }] }
    assert.fail('unexpected endpoint')
  }
  const state = await f.run({ ...f.cmd, minutes: 41 })
  const result = report(state), scans = result.timeline!.filter((e: any) => e.type === 'observed') as any[]
  assert.deepEqual(checked, [1, 1, 1, 1, 2, 2, 3, 3, 1, 1])
  assert.deepEqual(scans[0].triage.map((i: any) => [i.issue, i.draft, i.action]), [[12, 1, 'review_draft'], [9, null, 'triage']])
  assert.deepEqual(scans[1].triage, [])
  assert.equal(scans[2].triage[0].change, 'changed')
  assert.equal(scans[0].gate.transition, 'newly_failing')
  assert.equal(scans[1].gate.transition, 'recovered')
  assert.equal(scans[4].gate.error, 'head_changed')
  assert.equal(scans[4].gate.quality, undefined)
  assert.equal(result.observations.unavailable, 1)
  assert.match(result.summary!.join(' '), /typescript:S123/)
  assert.doesNotMatch(JSON.stringify(result) + text(f.file(state.runId)), /private-body|app\.ts|nightfix\/repair/)
  for (const r of f.calls) {
    assert.equal(r.method, 'GET')
    assert.equal(r.credentials, 'omit')
    assert.equal(r.redirect, 'error')
    assert.deepEqual([...r.headers], [['accept', 'application/json']])
  }
})

test('outage is not idle; backoff suppresses follow-up calls, partial pagination and missing analysis never pass', async t => {
  const f = fixture(t)
  f.control.respond = url => {
    if (f.calls.length === 1) return new Response(null, { status: 429, headers: { 'retry-after': '4200' } })
    if (url.startsWith(`${api}/issues?`)) return new Response(null, { status: 503 })
    if (url.startsWith(`${api}/pulls?`)) return [pull(1, 'a'.repeat(40))]
    if (url === sonar) return { pullRequests: [] }
    return pull(1, 'a'.repeat(40))
  }
  const state = await f.run({ ...f.cmd, minutes: 71 })
  assert.equal(f.calls.length, 5)
  assert.equal(report(state).observations.unavailable, 2)
  assert.match(JSON.stringify(report(state)), /missing_analysis/)
  assert.deepEqual(state.events.filter(e => e.type === 'poll').map(e => e.at), [epoch, epoch + 70 * minute])
  f.control.respond = () => Response.json([], { headers: { link: '<https://example.invalid>; rel="next"' } })
  const partial = await f.run({ ...f.cmd, minutes: 1 })
  assert.equal(f.calls.length, 9)
  assert.equal(report(partial).observations.unavailable, 1)
  assert.match(JSON.stringify(report(partial)), /partial_scan/)
})

test('cancel mid-poll and resume after downtime: no replay of the reserved slot or extra time', async t => {
  const f = fixture(t), cancel = new AbortController()
  f.control.respond = () => { cancel.abort(); return [] }
  const first = await f.run(f.cmd, cancel.signal)
  assert.equal(f.calls.length, 1)
  assert.equal(report(first).incompletePoll, true)
  f.advance(25 * minute)
  f.control.respond = () => []
  const result = report(await f.run(resume(first.runId)))
  assert.equal(result.timing.gapMs, 25 * minute)
  assert.equal(result.timing.longestContinuousMs, 6 * minute)
  assert.equal(result.observations.idle, 1)
  assert.equal(f.calls.length, 3)
})

test('late wake is a gap, not continuous evidence or catch-up polls; deadline gates dispatch', async t => {
  const f = fixture(t)
  f.simulated.sleep = async () => { f.time.wall += 20 * minute }
  const result = report(await f.run({ ...f.cmd, minutes: 16, maxRepairs: 5 }))
  assert.equal(result.timing.gapMs, 20 * minute)
  assert.equal(result.timing.longestContinuousMs, 0)
  assert.equal(result.observations.idle, 1)
  assert.deepEqual(f.workers, [])
})

test('a blocked job still loses the entire interval even with matching clocks', async t => {
  const f = fixture(t)
  f.worker.plan = async () => ['401']
  f.worker.run = async (_, { started }) => {
    started(randomUUID())
    f.time.wall += 216_000
    f.time.mono += 216_000 // no event-loop callbacks during a stall
  }
  f.worker.inspect = async () => ({ base: f.cmd.base, rule: '401', startedAt: epoch, deadline: epoch + 16 * minute,
    status: 'done', result: outcome('rejected') })
  const { timing } = report(await f.run({ ...f.cmd, maxRepairs: 1 }))
  assert.equal(timing.gapMs, 216_000)
  assert.equal(timing.localMs, 0)
  assert.equal(timing.longestContinuousMs, f.cmd.minutes * minute - 216_000)
})

function outcome(status: 'local_verified' | 'rejected'): Outcome {
  return { status, previewId: randomUUID(), patchHash: status === 'local_verified' ? hash('patch') : null,
    receipts: stages.slice(0, status === 'local_verified' ? 5 : 4).map(stage => ({ stage, stageId: randomUUID(),
      receiptHash: hash(stage), checkpointId: `workflow_checkpoint_${randomUUID()}` })) }
}

test('370 simulated minutes: one timer continues through five 216-second jobs, no export', async t => {
  const f = fixture(t)
  let jobs = 0, start = 0
  f.worker.plan = async () => [candidates[jobs].rule]
  f.worker.run = async (_, { started }) => {
    start = f.time.wall
    started(randomUUID())
    f.advance(216_000)
    jobs++
  }
  f.worker.inspect = async () => ({ base: f.cmd.base, startedAt: start, deadline: start + 16 * minute,
    rule: candidates[jobs - 1].rule, status: 'done', result: outcome('rejected') })
  const s = await f.run({ ...f.cmd, minutes: 370, maxRepairs: 5 })
  const result = report(readWatch(f.data, s.runId))
  assert.equal(jobs, 5)
  assert.equal(result.mode, 'simulated')
  assert.equal(result.observations.idle, 37)
  assert.equal(result.timing.gapMs, 0)
  assert.equal(result.timing.localMs, 5 * 216_000)
  assert.equal(result.timing.longestContinuousMs, 370 * minute)
  assert.equal(s.events.filter(e => e.type === 'pulse').length, 740)
  assert.throws(() => exportWatch(f.data, f.runs, s.runId))
  assert.equal(existsSync(f.runs), false)
})

test('one bounded shift per poll, failed claims count, then monitoring continues after cap or drain', async t => {
  const f = fixture(t)
  const started: string[] = []
  let shift = '', start = 0
  f.worker.plan = async () => started.length ? ['403'] : ['401', '403']
  f.worker.run = async (cmd, options) => {
    assert.deepEqual(cmd, { action: 'start', base: f.cmd.base, local: true, maxJobs: 1, maxMinutes: 16 })
    started.push(options.admission.rule)
    shift = randomUUID()
    start = f.time.wall
    options.started(shift)
    f.advance(5000)
  }
  f.worker.inspect = async id => {
    assert.equal(id, shift)
    return { base: f.cmd.base, startedAt: start, deadline: start + 16 * minute, rule: started.length === 1 ? '401' : '403',
      status: 'done', result: outcome(started.length === 1 ? 'rejected' : 'local_verified') }
  }
  const result = report(await f.run({ ...f.cmd, minutes: 45, maxRepairs: 2 }))
  assert.deepEqual(started, ['401', '403'])
  assert.deepEqual(result.claims.map(c => c.outcome?.status), ['rejected', 'local_verified'])
  assert.equal(result.timing.localMs, 10_000)
  assert.equal(result.observations.idle, 5)
  f.worker.plan = async () => { f.workers.push('plan'); return [] }
  const drained = report(await f.run({ ...f.cmd, maxRepairs: 3 }))
  assert.deepEqual(f.workers, ['plan'])
  assert.equal(drained.observations.idle, 4)
})

test('lost parent response reconciles a finished child; missing identity or duplicate plan cannot redispatch', async t => {
  const f = fixture(t)
  const shift = randomUUID(), cmd = { ...f.cmd, maxRepairs: 3 }
  let id = '', intent = '', bound = '', calls = 0
  f.worker.plan = async () => ['401']
  f.worker.run = async (_, { started }) => {
    calls++
    intent = text(f.file(id))
    started(shift)
    bound = text(f.file(id))
    throw new Error(secret)
  }
  const result = outcome('local_verified')
  f.worker.inspect = async child => {
    assert.equal(child, shift)
    return { base: cmd.base, rule: '401', startedAt: epoch, deadline: epoch + 16 * minute, status: 'done', result }
  }
  const initial = await runWatch(f.paths, cmd, { simulated: f.simulated, started: run => { id = run } })
  assert.equal(report(initial).claims[0].outcome?.patchHash, result.patchHash)
  assert.match(JSON.stringify(report(initial)), /plan_blocked/)
  writeFileSync(f.file(id), bound)
  f.time.wall = epoch + 2 * minute
  const restored = report(await f.run(resume(id)))
  assert.equal(restored.claims[0].outcome?.patchHash, result.patchHash)
  assert.equal(restored.timing.gapMs, 2 * minute)
  assert.equal(restored.timing.restarts, 1)
  writeFileSync(f.file(id), intent)
  const uncertain = report(await f.run(resume(id)))
  assert.equal(uncertain.claims[0].outcome?.status, 'review')
  assert.equal(calls, 1)
  await assert.rejects(f.run(cmd))
})

test('exclusive Omega lock, cancellation and manual resume preserve the deadline and only resume the bound child', async t => {
  const f = fixture(t), controller = new AbortController(), shift = randomUUID()
  const cmd = { ...f.cmd, maxRepairs: 1 }, commands: string[] = []
  let finished = false, competing = false, propagated = false
  f.worker.plan = async () => ['401']
  f.worker.run = async (command, options) => {
    commands.push(command.action)
    options.started(shift)
    if (command.action === 'start') {
      await assert.rejects(f.run(cmd), /locked/)
      competing = true
      controller.abort()
      propagated = options.signal.aborted
    } else finished = command.runId === shift
  }
  f.worker.inspect = async () => ({ base: cmd.base, startedAt: epoch, deadline: epoch + 16 * minute, rule: '401',
    ...finished ? { status: 'done' as const, result: outcome('local_verified') } : { status: 'paused' as const } })
  const paused = await f.run(cmd, controller.signal)
  assert.ok(propagated && competing)
  assert.equal(report(paused).status, 'paused')
  await assert.rejects(f.run(cmd))
  await assert.rejects(runWatch(f.paths, resume(paused.runId)))
  f.advance(3 * minute)
  const resumed = report(await f.run(resume(paused.runId)))
  assert.deepEqual(commands, ['start', 'resume'])
  assert.equal(resumed.deadline, new Date(paused.deadline).toISOString())
  assert.equal(resumed.timing.longestContinuousMs, 28 * minute)
  assert.equal(resumed.timing.gapMs, 3 * minute)
  assert.equal(resumed.claims[0].outcome?.status, 'local_verified')
})

function waiting(f: ReturnType<typeof fixture>, wait: number) {
  const shift = randomUUID(), calls: string[] = []
  const denial = { role: 'detective' as const, reset: epoch + wait * minute, receiptHash: hash('denied') }
  let watchId = '', until = 0
  f.worker.plan = async () => ['401']
  f.worker.run = async (cmd, options) => {
    calls.push(cmd.action)
    watchId = options.admission.watchId!
    until = options.admission.deadline
    options.started(shift)
  }
  f.worker.inspect = async id => {
    assert.equal(id, shift)
    return { status: 'deferred', base: f.cmd.base, rule: '401', startedAt: epoch, deadline: epoch + 16 * minute,
      watch: { watchId, until }, denial }
  }
  return calls
}

for (const [reason, wait, maxRepairs] of [['invocation_cap', 5, 1], ['outside_window', 33, 2], ['insufficient_time', 15, 2]] as const) {
  test(`quota: ${reason} cannot extend time or authorize a fourth invocation`, async t => {
    const f = fixture(t), calls = waiting(f, wait)
    const result = report(await f.run({ ...f.cmd, maxRepairs }))
    assert.deepEqual(calls, ['start'])
    assert.equal(result.observations.idle, 4)
    assert.equal(result.quota[0].status, 'deferred_for_review')
    assert.equal(result.quota[0].reason, reason)
    assert.match(result.summary!.join(' '), new RegExp(reason))
    assert.equal(result.timing.localMs, 0)
  })
}

test('quota: cancellation before retry intent, downtime past the watch deadline, no catch-up', async t => {
  const f = fixture(t), calls = waiting(f, 10), cancel = new AbortController()
  f.simulated.sleep = async () => cancel.abort()
  const first = await f.run({ ...f.cmd, maxRepairs: 3 }, cancel.signal)
  assert.equal(report(first, false).quota[0].status, 'waiting')
  f.advance(60 * minute)
  const result = report(await f.run(resume(first.runId)))
  assert.deepEqual(calls, ['start'])
  assert.equal(result.quota[0].reason, 'insufficient_time')
  assert.equal(result.deadline, new Date(first.deadline).toISOString())
  assert.equal(result.observations.idle, 1)
})

test('quota: crash before intent resumes once after reset without advancing the separate network backoff', async t => {
  const f = fixture(t), calls = waiting(f, 25), cancel = new AbortController(), sleep = f.simulated.sleep
  f.control.respond = () => f.calls.length === 1 ? new Response(null, { status: 429 }) : []
  f.simulated.sleep = async () => cancel.abort()
  const paused = await f.run({ ...f.cmd, minutes: 71, maxRepairs: 2 }, cancel.signal)
  const file = f.file(paused.runId), { checksum, ...running } = JSON.parse(text(file))
  assert.equal(running.events.pop().type, 'paused')
  writeFileSync(file, JSON.stringify({ ...running, checksum: hash(JSON.stringify(running)) }) + '\n')
  f.advance(30 * minute)
  const run = f.worker.run, inspect = f.worker.inspect
  f.worker.run = async (cmd, options) => {
    assert.equal(f.time.wall, epoch + 30 * minute)
    assert.equal(f.calls.length, 1)
    assert.equal(cmd.action, 'resume')
    await run(cmd, options)
    const retry = options.admission.retry
    f.worker.inspect = async id => ({ ...await inspect(id), retry, status: 'done', result: outcome('local_verified') })
    throw new Error(secret) // only the linked child evidence can prove the outcome
  }
  f.simulated.sleep = sleep
  const state = await f.run(resume(paused.runId))
  assert.deepEqual(calls, ['start', 'resume'])
  assert.equal(report(state).quota[0].status, 'recovered')
  assert.deepEqual(state.events.filter(e => e.type === 'poll').map(e => e.at), [epoch, epoch + 60 * minute, epoch + 70 * minute])
})

test('quota: interruption after retry intent never sends again, including an unanswered child', async t => {
  const f = fixture(t), calls = waiting(f, 5), controller = new AbortController()
  const run = f.worker.run
  let saved = '', id = ''
  f.worker.run = async (cmd, options) => {
    await run(cmd, options)
    if (cmd.action === 'resume') {
      id = options.admission.watchId!
      saved = text(f.file(id))
      assert.equal(JSON.parse(saved).events.at(-1).type, 'quota_retry')
      controller.abort()
      throw new Error(secret)
    }
  }
  const first = await f.run({ ...f.cmd, maxRepairs: 2 }, controller.signal)
  assert.equal(report(first).status, 'paused')
  assert.ok(saved)
  writeFileSync(f.file(id), saved)
  const result = report(await f.run(resume(id)))
  assert.deepEqual(calls, ['start', 'resume'])
  assert.equal(result.observations.idle, 4)
  assert.equal(result.claims[0].outcome?.status, 'review')
  assert.equal(result.quota[0].retriesReserved, 1)
  assert.doesNotMatch(JSON.stringify(result), /private-body/)
})

test('checksum, identity, event ordering, unexpected fields and links fail closed on read and resume', async t => {
  const f = fixture(t), cancel = new AbortController()
  f.simulated.sleep = async () => cancel.abort()
  const { runId } = await f.run(f.cmd, cancel.signal)
  const path = f.file(runId), raw = text(path)
  writeFileSync(path, raw.replace('paused', 'finished'))
  assert.throws(() => readWatch(f.data, runId))
  for (const edit of [(s: any) => { s.runId = randomUUID() }, (s: any) => { s.events[0].processId = '../../outside' },
    (s: any) => { s.events[2].result.message = secret }, (s: any) => { s.events[2].result.pulls = [{ number: 1, sha: secret }] },
    (s: any) => { s.deadline++ }, (s: any) => { s.events.push(s.events[1]) }]) {
    const { checksum, ...s } = JSON.parse(raw)
    edit(s)
    writeFileSync(path, JSON.stringify({ ...s, checksum: hash(JSON.stringify(s)) }) + '\n')
    assert.throws(() => readWatch(f.data, runId))
    await assert.rejects(f.run(resume(runId)))
  }
  rmSync(path)
  symlinkSync(join(f.paths.repo, '.gitignore'), path)
  assert.throws(() => readWatch(f.data, runId))
  assert.throws(() => readWatch(f.data, '../' + runId))
  assert.deepEqual(f.workers, [])
})

test('synthetic export fixture: scalar projection only, no overwrite or link traversal; real ignore policy', t => {
  const f = fixture(t), runId = randomUUID(), processId = `agent_process_${randomUUID()}`
  const dir = join(f.data, 'night-watch', runId)
  mkdirSync(dir, { recursive: true })
  // Construct a terminal schema fixture, never re-label a simulated run.
  const state: State = { schema: 1, runId, mode: 'actual', startedAt: epoch, deadline: epoch + minute,
    base: f.cmd.base, minutes: 1, maxRepairs: 0, events: [] }
  save(dir, state, { type: 'segment', at: epoch, gap: true, processId })
  save(dir, state, { type: 'poll', at: epoch, gap: false })
  const sha = 'a'.repeat(40)
  save(dir, state, { type: 'observed', at: epoch + 1, gap: false, result: { issues: [], pulls: [{ number: 3, sha, covers: null }],
    github: 4, sonar: 3, gate: { number: 3, sha, quality: 'ERROR', analyzed: epoch, count: 1, rules: ['private-token:S123'] } } })
  assert.throws(() => exportWatch(f.data, f.runs, runId))
  save(dir, state, { type: 'finished', at: epoch + minute, gap: false })
  exportWatch(f.data, f.runs, runId)
  const path = `runs/public/${runId}.json`, output = join(f.paths.repo, path), raw = text(output)
  assert.equal(JSON.parse(raw).timeline[2].gate.rules[0], 'S123')
  assert.doesNotMatch(raw, /private|agent_process|checksum|\/|receiptHash|\.ts/)
  assert.throws(() => exportWatch(f.data, f.runs, runId))
  assert.equal(text(output), raw)
  const ignored = [`.data/night-watch/${runId}/state.json`, `runs/public/${runId}.tmp`, 'runs/public/private.json', `runs/${runId}.json`]
  assert.deepEqual(f.git('check-ignore', '--', ...ignored, path).split('\n'), ignored)
  rmSync(output)
  symlinkSync(f.file(runId), output)
  assert.throws(() => exportWatch(f.data, f.runs, runId))
  assert.equal(readWatch(f.data, runId).runId, runId)
})

test('issue approval syntax requires unique issue numbers and full pins', () => {
  const prefix = ['start', '--base', 'b'.repeat(40), '--minutes', '31', '--issues']
  const pin = 'a'.repeat(64)
  for (const list of [[], ['1:bad'], ['0:'+pin], ['1:'+pin,'1:'+'b'.repeat(64)], ['1:'+pin,'2:'+pin]]) {
    assert.throws(() => parseArgs([...prefix,...list]))
  }
  const cmd = parseArgs([...prefix,'11:'+pin])
  assert.ok(cmd.action === 'start')
  assert.equal(cmd.maxRepairs, 1)
})

async function issueWatch(t: test.TestContext) {
  const f = fixture(t)
  const { repo, data } = f.paths
  mkdirSync(join(repo,'src'))
  symlinkSync(resolve('node_modules'),join(repo,'node_modules'))
  writeFileSync(join(repo,'src/pages.ts'), 'export function pages(n:number) {return Math.floor(n/10)}\n')
  writeFileSync(join(repo,'.git/info/exclude'),'/node_modules\n')
  f.git('add','src/pages.ts')
  const base = f.git('commit-tree', f.git('write-tree'), '-m', 'pages')
  f.git('update-ref', 'HEAD', base)
  const ticket = { ...issue(12,['bug']), labels:[{name:'bug'}], title:'pages rounds down', repository_url:api, author_association:'OWNER' }
  f.control.respond = url => {
    if (url.startsWith(api+'/issues?')) return [ticket, issue(13,['bug'])]
    if (url === api+'/issues/12') return ticket
    if (url.startsWith(api+'/pulls?')) return []
    return assert.fail(url)
  }
  const {plan,issue: fetchIssue} = await import('../scripts/orchestration/issue/plan.ts')
  const pin = plan(repo,base,await fetchIssue(12,f.simulated.transport,AbortSignal.timeout(5000))).summary.pin
  const command = { ...f.cmd, base, approvals: [{issue:12,pin}], maxRepairs:1 }
  const roles:string[] = []
  const runtime = { ...f.simulated, async dispatch(role:string, root:string) {
    roles.push(role)
    if (role === 'detective') writeFileSync(join(root,'diagnosis.json'), JSON.stringify({path:'src/pages.ts',cause:'rounding'}))
    if (role === 'reproducer') writeFileSync(join(root,'regression.ts'),`import test from 'node:test'
import assert from 'node:assert/strict'
import { pages } from '../src/pages.ts'
test('partial page',()=>assert.equal(pages(11),2))
`)
    if (role === 'surgeon') writeFileSync(join(root,'changes.json'),JSON.stringify([{before:'Math.floor',after:'Math.ceil'}]))
    return {sessionId:'fixture-'+role,modelSteps:1}
  }}
  const run = () => runWatch(f.paths,command,{simulated:runtime})
  return {f,command,ticket,roles,runtime,run,data}
}

test('pinned issue watch drives one real Omega preview and cannot repeat its claim', async t => {
  const {f,run,roles,data,command} = await issueWatch(t)
  const state = await run()
  const result = report(readWatch(data,state.runId))
  assert.equal(result.status,'finished')
  assert.deepEqual(roles,['detective','reproducer','surgeon'])
  assert.deepEqual(f.workers,[])
  assert.equal(result.attempts?.[0].result?.status,'review')
  assert.equal(result.unreservedInvocations,0)
  assert.ok(!JSON.stringify(result).includes(command.approvals[0].pin))
  assert.ok(!JSON.stringify(result).includes(secret))
  await assert.rejects(run)
  assert.equal(roles.length,3)
})
test('issue watch rejects a changed ticket without falling back to local jobs', async t => {
  const {f,run,ticket,roles} = await issueWatch(t)
  ticket.body = 'changed'
  const state = await run()
  assert.equal(report(state).attempts?.[0].result?.status,'blocked')
  assert.deepEqual([...roles,...f.workers],[])
})
test('an interrupted issue intent resumes monitoring without another model call', async t => {
  const {f,run,roles,runtime} = await issueWatch(t)
  const state = await run()
  const index = state.events.findIndex(e => e.type === 'issue_intent')
  assert.ok(index > 0)
  const events = state.events.slice(0,index+1)
  const truncated = {...state,events}
  writeFileSync(f.file(state.runId),JSON.stringify({...truncated,checksum:hash(JSON.stringify(truncated))})+'\n')
  const restored = await runWatch(f.paths,resume(state.runId),{simulated:runtime})
  assert.equal(report(restored).attempts?.[0].result?.status,'interrupted')
  assert.equal(roles.length,3)
})

test('a stacked owner fix suppresses duplicate work during every poll', async t => {
  const {f,run,roles} = await issueWatch(t)
  const earlier = f.control.respond
  const draft = { ...pull(21,'c'.repeat(40)), author_association:'OWNER', body:'Fixes #12. Stacked on #19.' }
  draft.base.ref = 'feature/parent'
  f.control.respond = url => {
    if (url.startsWith(api+'/pulls?')) return [draft]
    if (url === api+'/pulls/21') return draft
    if (url === sonar) return {pullRequests:[]}
    return earlier(url)
  }
  const state = await run()
  assert.deepEqual(roles,[])
  assert.deepEqual(report(state).attempts,[])
  assert.ok(state.events.some(e => e.type === 'observed' && Array.isArray(e.result.pulls) &&
    e.result.pulls[0]?.covers === 12))
})

test('two pinned issues run on different polls, each from the original clean commit', async t => {
  const {f,command,ticket,roles,runtime,run} = await issueWatch(t)
  const second = {...ticket, number:13, title:'pages partial result'}
  const earlier = f.control.respond
  f.control.respond = url => url === api+'/issues/13' ? second : earlier(url)
  const {plan,issue: fetchIssue} = await import('../scripts/orchestration/issue/plan.ts')
  const pin = plan(f.paths.repo,command.base,await fetchIssue(13,runtime.transport,AbortSignal.timeout(5000))).summary.pin
  command.approvals.push({issue:13,pin})
  command.maxRepairs = 2
  const state = await run()
  const intents = state.events.filter(e => e.type === 'issue_intent')
  assert.deepEqual(intents.map(e => e.issue),[12,13])
  assert.ok(intents[1].at - intents[0].at >= 10*minute)
  assert.deepEqual(report(state).attempts?.map(a => a.result?.status),['review','review'])
  assert.equal(roles.length,6)
  assert.equal(f.git('status','--porcelain'),'')
})

test('partial observations never authorize a pinned issue dispatch', async t => {
  const {f,roles,run} = await issueWatch(t)
  const earlier = f.control.respond
  f.control.respond = url => url.startsWith(api+'/pulls?') ? new Response(null,{status:503}) : earlier(url)
  const state = await run()
  assert.equal(state.events.filter(e => e.type === 'observed').length,4)
  assert.deepEqual(report(state).attempts,[])
  assert.deepEqual(roles,[])
})
