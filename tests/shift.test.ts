import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { LocalSandbox } from '@future-agi/omega-core'
import { hash } from '../scripts/omega-tirion/storage.ts'
import { anchor, boundary, excerpt, source } from '../scripts/orchestration/github/contract.ts'
import { fallback, reviewedBase } from '../scripts/orchestration/github/diagnostic.ts'
import { parseArgs } from '../scripts/orchestration/shift/cli.ts'
import { inspect, plan, runShift } from '../scripts/orchestration/shift/queue.ts'
import { candidates } from '../scripts/orchestration/shift/state.ts'

const text = (file: string) => readFileSync(file, 'utf8')
const resume = (runId: string) => ({ action: 'resume', runId } as const)
function seal(file: string, edit: (s: any) => void) {
  const { checksum, ...s } = JSON.parse(text(file))
  edit(s)
  writeFileSync(file, JSON.stringify({ ...s, checksum: hash(JSON.stringify(s)) }) + '\n')
}

// Guardian sees a tiny project, never this suite.
function fixture(t: test.TestContext, barrier?: 'skip' | 'cancel') {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-shift-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo'), data = join(root, 'private')
  mkdirSync(join(repo, 'scripts/omega-tirion'), { recursive: true })
  mkdirSync(join(repo, 'tests'))
  const ready = join(root, 'ready'), release = join(root, 'release'), acknowledged = join(root, 'acknowledged')
  if (barrier) writeFileSync(join(repo, 'tests/barrier.test.ts'), `
    import test from 'node:test'
    import { existsSync, writeFileSync } from 'node:fs'
    import { setTimeout as wait } from 'node:timers/promises'
    test('wait for the supervising event loop', async t => {
      const limit = Date.now() + 10_000
      writeFileSync(${JSON.stringify(ready)}, process.cwd())
      while (!existsSync(${JSON.stringify(release)})) {
        if (Date.now() >= limit) throw new Error('No response')
        await wait(10)
      }
      writeFileSync(${JSON.stringify(acknowledged)}, 'ok')
      ${barrier === 'skip' ? "t.skip('private-reason')" : ''}
    })
  `)
  for (const file of [anchor, 'scripts/omega-tirion/storage.ts', 'scripts/omega-tirion/fixture.ts',
    'scripts/omega-tirion/evidence.ts', 'package.json', 'tsconfig.json']) writeFileSync(join(repo, file), text(file))
  const original = reviewedBase(text(source))
  writeFileSync(join(repo, source), original)
  writeFileSync(join(repo, '.gitignore'), 'node_modules\ndist/\n.data/\n')
  writeFileSync(join(repo, 'index.html'), '<main>synthetic</main>')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: {
    PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Offline', GIT_COMMITTER_NAME: 'Offline',
    GIT_AUTHOR_EMAIL: 'offline@example.invalid', GIT_COMMITTER_EMAIL: 'offline@example.invalid'
  } }).trim()
  git('init', '-q')
  git('add', '.')
  const base = git('commit-tree', git('write-tree'), '-m', 'synthetic')
  git('update-ref', 'HEAD', base)
  symlinkSync(resolve('node_modules'), join(repo, 'node_modules'), 'dir')
  const calls: string[] = [], network: string[] = []
  const control = { onCall: () => {}, fail: false }
  t.mock.method(globalThis, 'fetch', async () => { network.push('request'); assert.fail('Unexpected network') })
  t.mock.method(LocalSandbox.prototype, 'run', async function (this: LocalSandbox, cmd: Parameters<LocalSandbox['run']>[0]) {
    assert.match(cmd.command, /(^|\/)tirion$/)
    const { input, rule } = candidates[Math.floor(calls.length / 3)]
    const role = ['detective', 'reproducer', 'surgeon'][calls.length % 3]
    calls.push(`${rule}:${role}`)
    control.onCall()
    assert.equal(await this.readFile('diagnose.ts'), excerpt(original))
    if (role === 'detective') await this.writeFile('cause.json', JSON.stringify({ rule, cause: 'embedded-number' }))
    else if (role === 'reproducer') await this.writeFile('regression.test.ts', `import test from "node:test";
import assert from "node:assert/strict";
import { diagnose } from "../scripts/omega-tirion/worker.ts";
test("diagnostic boundary", () => {
  assert.equal(diagnose("${input}"), "${fallback}");
});
`)
    else await this.writeFile('diagnose.ts', excerpt(original).replace(`/${rule}|`, `/${boundary(rule)}|`))
    const exitCode = control.fail ? 75 : 0
    const stdout = JSON.stringify({ model_steps: 2, exit_code: exitCode, outcome: { status: 'completed' },
      exit_classification: exitCode ? 'connection_lost' : 'success', final_text: 'private-transcript' })
    return { exitCode, stdout, stderr: 'private-token', timedOut: false }
  })
  const cmd = { action: 'start', local: true, maxJobs: 2, maxMinutes: 2, base } as const
  const dir = (id: string) => join(data, 'shifts', id)
  const state = (id: string) => join(dir(id), 'state.json')
  const child = (id: string, childId: string) => join(dir(id), 'github-repair', childId)
  t.after(() => assert.deepEqual(network, []))
  return { paths: { repo, data }, cmd, calls, control, dir, state, child, git, ready, release, acknowledged }
}

test('only explicit bounded local start or UUID resume can dispatch', () => {
  const base = 'a'.repeat(40), id = randomUUID()
  const args = ['start', '--local', '--base', base, '--max-jobs', '5', '--max-minutes', '420']
  assert.equal(parseArgs([]).action, 'usage')
  assert.equal(parseArgs(['plan']).action, 'plan')
  assert.equal(parseArgs(['plan', '--base', base]).action, 'plan')
  for (const action of ['resume', 'status', 'report']) assert.deepEqual(parseArgs([action, '--run-id', id]), { action, runId: id })
  assert.deepEqual(parseArgs(args), { action: 'start', local: true, base, maxJobs: 5, maxMinutes: 420 })
  for (const invalid of [['start'], ['resume', '--run-id', '../' + id], args.slice(0, -2), args.toSpliced(1, 1),
    args.with(3, '9c1ff4e'), args.with(5, '0'), args.with(5, '6'), args.with(7, '0'), args.with(7, '421'),
    args.with(7, '1e2'), [...args, '--publish'], ['plan', '--local']]) assert.throws(() => parseArgs(invalid))
})

test('read-only five-rule plan, stale and dirty bases never dispatch or create data', async t => {
  const { paths, cmd, calls } = fixture(t)
  const result = await plan(paths)
  assert.equal(result.base, cmd.base)
  assert.deepEqual(result.rules, ['401', '403', '429', 'rate-limit', 'quota-exceeded'])
  await assert.rejects(runShift(paths, { ...cmd, base: '0'.repeat(40) }, { simulated: {} }))
  writeFileSync(join(paths.repo, 'untracked'), 'private')
  await assert.rejects(plan(paths, cmd.base))
  await assert.rejects(runShift(paths, cmd, { simulated: {} }))
  assert.equal(existsSync(paths.data), false)
  assert.deepEqual(calls, [])
})

test('supervisor admission under the lock cannot substitute a rule or exceed its outer deadline', async t => {
  const { paths, cmd, calls } = fixture(t)
  for (const admission of [{ base: cmd.base, rule: '403' as const, deadline: Date.now() + 180_000 },
    { base: cmd.base, rule: '401' as const, deadline: Date.now() + 10_000 }]) {
    await assert.rejects(runShift(paths, { ...cmd, maxJobs: 1 }, { admission, simulated: {} }))
  }
  assert.deepEqual(calls, [])
})

test('exclusive Omega queue, cancelled checkpoint, resumed sequential repairs and terminal child gap', { timeout: 110_000 }, async t => {
  const { paths, calls, cmd, state, child, dir, git } = fixture(t)
  const cancel = new AbortController()
  let id = '', lastSnapshot = ''
  const first = await runShift(paths, cmd, { signal: cancel.signal, started: run => { id = run }, simulated: {
    async afterCheckpoint(stage) {
      if (stage === 'detective') {
        const snapshot = inspect(paths.data, id, false)
        assert.equal(snapshot.status, 'running')
        assert.equal(snapshot.jobs[0].checkpoints.length, 2)
        assert.equal(inspect(paths.data, id, true).events?.at(-1)?.type, 'checkpoint')
        await assert.rejects(runShift(paths, cmd, { simulated: {} }), /locked/)
        await assert.rejects(runShift(paths, resume(id), { simulated: {} }), /locked/)
        cancel.abort()
      }
    }
  } })
  assert.equal(first.status, 'paused', JSON.stringify(first))
  assert.deepEqual(calls, ['401:detective'])
  assert.equal(statSync(dir(id)).mode & 0o777, 0o700)
  assert.equal(statSync(state(id)).mode & 0o777, 0o600)
  await assert.rejects(runShift(paths, cmd, { simulated: {} }))
  await assert.rejects(runShift(paths, resume(id))) // no simulated -> actual conversion
  const result = await runShift(paths, resume(id), { simulated: { async afterCheckpoint(stage) {
    if (stage === 'guardian') lastSnapshot = text(state(id))
  } } })
  assert.equal(result.status, 'drained', JSON.stringify(result))
  assert.equal(result.mode, 'simulated')
  assert.equal(result.remoteSonar, 'unverified')
  assert.equal(result.verified, 2)
  assert.equal(result.pending, 0)
  assert.ok(result.activeMs > 0 && result.activeMs <= result.elapsedMs)
  assert.equal(result.deadline, first.deadline)
  assert.equal(result.jobs[0].childId, first.jobs[0].childId)
  assert.deepEqual(calls, ['401:detective', '401:reproducer', '401:surgeon', '403:detective', '403:reproducer', '403:surgeon'])
  for (const job of result.jobs) {
    assert.equal(job.checkpoints.length, 5)
    const diff = text(join(child(id, job.childId!), 'repair.diff'))
    assert.equal(hash(diff), job.patchHash)
    assert.ok(diff.includes(`diagnose-${job.rule}.test.ts`))
  }
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(git('rev-parse', 'HEAD'), cmd.base)
  assert.doesNotMatch(JSON.stringify(result) + text(state(id)), /private-|token|build 1401|release 4032|Do not run|\/|diagnose\(/)
  await assert.rejects(runShift(paths, resume(id), { simulated: {} }))
  // Lose only the final parent write. A forged child report cannot substitute for proof.
  const report = join(child(id, result.jobs[1].childId!), 'report.json'), original = text(report)
  writeFileSync(state(id), lastSnapshot)
  writeFileSync(report, original.replace(result.jobs[1].patchHash!, '0'.repeat(64)))
  assert.equal((await runShift(paths, resume(id), { simulated: {} })).status, 'review')
  writeFileSync(report, original)
  writeFileSync(state(id), lastSnapshot)
  const completed = await runShift(paths, resume(id), { simulated: {} })
  assert.equal(completed.verified, 2)
  assert.equal(completed.jobs[1].patchHash, result.jobs[1].patchHash)
  assert.equal(calls.length, 6)
  // A new start cannot reclaim either finished rule. Expire during admission,
  // before even the first new intent, without sleeping or contacting a model.
  const now = Date.now
  const next = await runShift(paths, cmd, { simulated: {}, started() {
    t.mock.method(Date, 'now', () => now() + 180_000)
  } })
  assert.equal(next.status, 'expired')
  assert.deepEqual(next.jobs.map(j => j.rule), ['429', 'rate-limit'])
  assert.equal(next.pending, 2)
  assert.equal(calls.length, 6)
})

for (const mode of ['skip', 'cancel'] as const) {
  test(`local Guardian yields during the real isolated suite; ${mode} cannot produce a green receipt`, async t => {
    const { paths, cmd, calls, child, ready, release, acknowledged } = fixture(t, mode)
    const controller = new AbortController()
    let checkout = ''
    const timer = setInterval(() => {
      if (!existsSync(ready)) return
      checkout = text(ready)
      if (!checkout) return
      clearInterval(timer)
      writeFileSync(release, 'continue')
      if (mode === 'cancel') controller.abort()
    }, 10)
    try {
      const result = await runShift(paths, { ...cmd, maxJobs: 1 }, { simulated: {}, signal: controller.signal })
      assert.ok(checkout)
      assert.equal(existsSync(checkout), false)
      if (mode === 'skip') {
        assert.equal(text(acknowledged), 'ok') // impossible if the parent blocked through suite exit
        assert.equal(result.jobs[0].status, 'rejected')
      } else assert.ok(controller.signal.aborted && ['paused', 'review'].includes(result.status))
      assert.deepEqual(calls, ['401:detective', '401:reproducer', '401:surgeon'])
      assert.equal(result.verified, 0)
      assert.equal(result.jobs[0].checkpoints.length, 4)
      assert.equal(result.jobs[0].patchHash, undefined)
      const root = child(result.runId, result.jobs[0].childId!)
      for (const file of ['guardian.json', 'repair.diff']) assert.equal(existsSync(join(root, file)), false)
      assert.doesNotMatch(text(join(root, 'tools.jsonl')), /private-reason|nightfix-main-/)
    } finally { clearInterval(timer) }
  })
}

test('lost outcome and interrupted native dispatch cannot be replayed', async t => {
  const { paths, cmd, calls, control, child, state } = fixture(t)
  let id = '', parent = '', root = '', saved = '', journal = ''
  control.fail = true
  control.onCall = () => {
    parent = text(state(id))
    root = child(id, inspect(paths.data, id, true).jobs[0].childId!)
    saved = text(join(root, 'state.json'))
    journal = text(join(root, 'tools.jsonl'))
  }
  const result = await runShift(paths, cmd, { started: run => { id = run }, simulated: {} })
  assert.equal(result.status, 'review')
  assert.equal(result.pending, 1)
  assert.doesNotMatch(JSON.stringify(result), /private-|token|build 1401/)
  writeFileSync(state(id), parent)
  rmSync(join(root, 'report.json'))
  writeFileSync(join(root, 'state.json'), saved)
  writeFileSync(join(root, 'tools.jsonl'), journal)
  assert.equal((await runShift(paths, resume(id), { simulated: {} })).status, 'review')
  await assert.rejects(runShift(paths, resume(id), { simulated: {} }))
  assert.deepEqual(calls, ['401:detective'])
})

test('invalid identities, transitions, checkpoint and expired downtime fail closed', async t => {
  const { paths, cmd, calls, child, state } = fixture(t)
  const cancel = new AbortController()
  const paused = await runShift(paths, cmd, { signal: cancel.signal, simulated: { async afterCheckpoint() { cancel.abort() } } })
  assert.equal(paused.status, 'paused')
  const id = paused.runId, file = state(id), original = text(file)
  const attempt = () => runShift(paths, resume(id), { simulated: {} })
  for (const edit of [(s: any) => { s.runId = randomUUID() }, (s: any) => { s.maxJobs = 6 },
    (s: any) => { s.rules[1] = s.rules[0] }, (s: any) => { s.events[1].childId = '../private' },
    (s: any) => { s.events[2].stage = 'guardian' }, (s: any) => { s.events[0].extra = 'private-token' }]) {
    writeFileSync(file, original)
    seal(file, edit)
    assert.throws(() => inspect(paths.data, id, true))
    await assert.rejects(attempt())
  }
  writeFileSync(file, original)
  seal(file, s => { s.events = s.events.slice(0, 1) })
  assert.equal((await attempt()).status, 'review') // intent without child ID is not permission to start again
  writeFileSync(file, original)
  const nested = join(child(id, paused.jobs[0].childId!), 'state.json'), snapshot = text(nested)
  seal(nested, s => { s.checkpoint.nextNodeIds = ['surgeon'] })
  assert.equal((await attempt()).status, 'review')
  writeFileSync(nested, snapshot)
  writeFileSync(file, original)
  const now = Date.now
  t.mock.method(Date, 'now', () => now() + 180_000)
  const expired = await attempt()
  assert.equal(expired.status, 'expired')
  assert.equal(expired.deadline, paused.deadline)
  assert.ok(expired.elapsedMs - expired.activeMs >= 120_000)
  assert.deepEqual(calls, [])
})
