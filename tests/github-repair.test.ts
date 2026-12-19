import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { LocalSandbox } from '@future-agi/omega-core'
import { parseArgs, run } from '../scripts/orchestration/github/cli.ts'
import { anchor, boundary, excerpt, regressionText, source } from '../scripts/orchestration/github/contract.ts'
import { reviewedBase } from '../scripts/orchestration/github/diagnostic.ts'
import { publish, remote } from '../scripts/orchestration/github/publish.ts'
import { api } from '../scripts/orchestration/github/scout.ts'
import { preview } from '../scripts/orchestration/github/workflow.ts'
import { stages } from '../scripts/orchestration/stages.ts'
import { repository } from '../scripts/scout/github.ts'

const text = (path: string) => readFileSync(path, 'utf8')
const expected = 'Tirion did not return a successful model result'
const issue = { number: 15, state: 'open', repository_url: api, author_association: 'OWNER',
  updated_at: '2026-01-01T00:00:00Z', title: 'private-title $(no) https://example.invalid',
  labels: [{ name: 'bug' }, { name: 'nightfix:repair' }],
  body: JSON.stringify({ function: 'diagnose', input: 'build 1401', expected }) }
const base = 'a'.repeat(40)
const head = 'b'.repeat(40)

function fixture(t: test.TestContext, failure = '') {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-github-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  const data = join(root, 'data')
  mkdirSync(join(repo, 'scripts/omega-tirion'), { recursive: true })
  mkdirSync(join(repo, 'tests'))
  for (const path of [anchor, 'scripts/omega-tirion/storage.ts', 'scripts/omega-tirion/evidence.ts', 'scripts/omega-tirion/fixture.ts']) {
    writeFileSync(join(repo, path), text(path))
  }
  // Keep these synthetic tests repeatable even after an actual accepted boundary repair.
  const original = reviewedBase(text(source))
  writeFileSync(join(repo, source), original)
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: JSON.parse(text('package.json')).scripts }))
  writeFileSync(join(repo, 'index.html'), '<main>synthetic</main>')
  writeFileSync(join(repo, '.gitignore'), 'dist/\nnode_modules/\n')
  writeFileSync(join(repo, 'tsconfig.json'), text('tsconfig.json'))
  if (failure === 'project') writeFileSync(join(repo, 'tests/skipped.test.ts'), "import test from 'node:test'; test.skip('skip', () => {})")
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root } }).trim()
  git('init', '-q')
  git('add', '.')
  const tree = git('write-tree')
  symlinkSync(resolve('node_modules'), join(repo, 'node_modules'), 'dir')
  writeFileSync(join(repo, source), 'private-developer-change')
  writeFileSync(join(repo, '.env'), 'private-dev-secret')
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected live network'))
  t.mock.method(LocalSandbox.prototype, 'run', async function (this: LocalSandbox, cmd: Parameters<LocalSandbox['run']>[0]) {
    const red = calls.length === 0
    calls.push(red ? 'reproducer' : 'surgeon')
    assert.match(cmd.command, /(^|\/)tirion$/)
    assert.match(cmd.args!.join(' '), /--no-subagents .*--allow-tool read_slice --allow-tool apply_patch --allow-tool write_file$/)
    assert.doesNotMatch(JSON.stringify(cmd), /private-|https:|GH_TOKEN|GITHUB_TOKEN|\.env/)
    assert.equal(await this.readFile('diagnose.ts'), excerpt(original))
    if (red) {
      assert.deepEqual(await this.listFiles('.'), ['diagnose.ts'])
      await this.writeFile('regression.test.ts', failure === 'skip' ? regressionText(0).replace('test(', 'test.skip(') : regressionText(0))
      if (failure === 'extra') await this.writeFile('extra', 'unrelated')
    } else {
      assert.equal(await this.readFile('regression.test.ts'), regressionText(0))
      await this.writeFile('diagnose.ts', excerpt(original).replace('/401|', `/${boundary('401')}|`) + (failure === 'edit' ? '\n' : ''))
      if (failure === 'test') await this.writeFile('regression.test.ts', regressionText(0) + ' ')
    }
    const exitCode = failure === 'lost' ? 75 : 0
    const stdout = JSON.stringify({ exit_code: exitCode, model_steps: 2, outcome: { status: 'completed' },
      final_text: 'private-transcript', exit_classification: exitCode ? 'connection_lost' : 'success' })
    return { exitCode, timedOut: false, stdout, stderr: 'private-stderr' }
  })
  const state = { issue: structuredClone(issue), base, head, gate: 'PENDING', check: 'success', branch: '',
    tree: '', message: '', draft: undefined as Record<string, unknown> | undefined, interrupt: '' }
  const writes: string[] = []
  const transport: typeof fetch = async (url, init) => {
    const path = String(url).slice(api.length + 1)
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.method, 'GET')
    assert.equal(new Headers(init.headers).has('authorization'), false)
    if (String(url).startsWith('https://sonarcloud.io/')) return Response.json({ pullRequests: [
      { key: '9', branch: state.branch, base: 'main', commit: { sha: head }, status: { qualityGateStatus: state.gate } }
    ] })
    assert.ok(String(url).startsWith(api + '/'))
    if (path.startsWith('issues?')) return Response.json([state.issue])
    if (path === 'issues/15') return Response.json(state.issue)
    if (path === 'commits/main') return Response.json({ sha: state.base, commit: { tree: { sha: tree } } })
    if (path.startsWith('git/ref/heads/nightfix/repair-')) return state.branch ? Response.json({ ref: `refs/heads/${state.branch}`,
      object: { type: 'commit', sha: state.head } }) : new Response(null, { status: 404 })
    if (path === `git/commits/${head}`) return Response.json({ sha: head, tree: { sha: state.tree }, parents: [{ sha: base }], message: state.message })
    if (path === 'pulls/9') return Response.json(state.draft)
    if (path.startsWith(`commits/${head}/check-runs`)) return Response.json({ total_count: 1,
      check_runs: [{ status: 'completed', conclusion: state.check, head_sha: head }] })
    if (path.startsWith(`commits/${head}/status`)) return Response.json({ total_count: 0, sha: head, statuses: [] })
    assert.fail(path)
  }
  const ctx = { repo, data, transport }
  const dir = (id: string) => join(data, 'github-repair', id)
  const trusted: typeof fetch = async (url, init) => {
    if (String(url) === 'https://api.github.com/user') return Response.json({ login: 'synthetic', id: 22 })
    const path = String(url).slice(api.length + 1)
    if (path.startsWith('pulls?state=all&head=')) return Response.json(state.draft ? [state.draft] : [])
    if (init?.method === 'GET') return transport(url, init)
    assert.equal(init?.method, 'POST')
    writes.push(path)
    const payload = JSON.parse(String(init?.body))
    const ok = (data: object) => {
      if (state.interrupt === path) throw new Error('private-connection-lost')
      return Response.json(data, { status: 201 })
    }
    if (path === 'git/trees') {
      assert.equal(payload.base_tree, tree)
      assert.deepEqual(payload.tree.map((file: { path: string }) => file.path), [source, 'tests/diagnose-401.test.ts'])
      assert.equal(payload.tree[1].content, regressionText(0))
      assert.equal(payload.tree[0].content, original.replace('/401|', `/${boundary('401')}|`))
      return ok({ sha: state.tree })
    }
    if (path === 'git/commits') {
      assert.deepEqual(payload.parents, [base])
      assert.equal(payload.tree, state.tree)
      state.message = payload.message
      return ok({ sha: head })
    }
    if (path === 'git/refs') {
      assert.equal(payload.sha, head)
      assert.match(payload.ref, /^refs\/heads\/nightfix\/repair-/)
      state.branch = payload.ref.slice('refs/heads/'.length)
      return ok({})
    }
    assert.equal(path, 'pulls')
    assert.equal(payload.draft, true)
    assert.equal(payload.base, 'main')
    assert.equal(payload.head, state.branch)
    const remote = { full_name: repository }
    state.draft = { number: 9, state: 'open', draft: true, body: payload.body, head: { sha: head, ref: state.branch, repo: remote },
      base: { ref: 'main', sha: base, repo: remote } }
    return ok(state.draft)
  }
  return { ctx, calls, state, writes, dir, tree, git, publisher: () => trusted }
}

test('default scan is read-only; selection refuses shell strings, wrong repo, non-opt-in and unsupported data', async t => {
  const { ctx, state, calls, writes } = fixture(t)
  for (const value of ['0', '01', '+2', '1;ls', '../2', '1e2', '9007199254740992', '15\n']) {
    assert.throws(() => parseArgs(['scan', '--issue', value]))
  }
  for (const args of [['publish'], ['--issue', '15'], ['preview', '--repo', 'other'], ['resume', '--run-id', '..']]) {
    assert.throws(() => parseArgs(args))
  }
  assert.equal((await run(ctx, [])).status, 'eligible')
  for (const change of [{ labels: [{ name: 'bug' }] }, { author_association: 'NONE' }, { state: 'closed' },
    { pull_request: {} }, { body: issue.body + '\n$(private-shell)' }, { body: issue.body.replace('1401', '401') },
    { body: 'x'.repeat(257) }, { body: issue.body.replace('diagnose', 'inclusiveDays') }]) {
    state.issue = { ...issue, ...change }
    assert.equal((await run(ctx, ['scan', '--issue', '15'])).status, 'idle')
  }
  state.issue = { ...issue, repository_url: 'elsewhere' }
  await assert.rejects(run(ctx, ['scan', '--issue', '15']))
  const empty = { ...ctx, transport: async () => Response.json([]) }
  assert.deepEqual(await run(empty, []), { repository, status: 'idle', modelCalls: 0 })
  assert.equal((await preview(empty)).status, 'idle')
  assert.deepEqual(calls, [])
  assert.deepEqual(writes, [])
})

test('verified preview, staged publication, lost draft response, idempotent resume and run-bound Guardian', async t => {
  const { ctx, state, calls, writes, dir, git, tree, publisher } = fixture(t)
  const cancel = new AbortController()
  let snapshot = '', journal = ''
  const interrupted = await preview(ctx, { issue: 15, signal: cancel.signal, async afterCheckpoint(name, id) {
    if (name !== 'reproducer') return
    snapshot = text(join(dir(id), 'state.json'))
    journal = text(join(dir(id), 'tools.jsonl'))
    cancel.abort()
  } })
  assert.deepEqual(calls, ['reproducer'])
  assert.ok(snapshot && journal)
  // Restore only the test generation captured at durable red, before cancellation finalized it.
  const folder = dir(interrupted.runId)
  rmSync(join(folder, 'report.json'))
  writeFileSync(join(folder, 'state.json'), snapshot)
  writeFileSync(join(folder, 'tools.jsonl'), journal)
  const result = await preview(ctx, { resume: interrupted.runId })
  assert.equal(result.status, 'local_verified', JSON.stringify(result))
  assert.deepEqual(result.completed, stages)
  assert.deepEqual(calls, ['reproducer', 'surgeon'])
  assert.deepEqual(writes, [])
  const { runId, patchHash } = result
  assert.ok(patchHash)
  const root = dir(runId)
  assert.equal(git('write-tree'), tree)
  assert.equal(text(join(ctx.repo, source)), 'private-developer-change')
  for (const file of readdirSync(root).filter(name => name !== 'omega')) {
    assert.doesNotMatch(text(join(root, file)), /private-|https:\/\/example|Do not run commands|Create only regression/)
  }
  state.tree = JSON.parse(text(join(root, 'guardian.json'))).tree
  const send = () => publish(ctx, runId, patchHash, publisher)
  const verify = () => remote(ctx, runId, patchHash)
  await assert.rejects(verify())
  await assert.rejects(publish(ctx, runId, '0'.repeat(64), publisher))
  state.base = 'c'.repeat(40)
  await assert.rejects(send())
  state.base = base
  state.issue.labels = []
  await assert.rejects(send())
  state.issue = structuredClone(issue)
  for (const name of ['repair.diff', 'diagnose.ts', 'regression.test.ts', 'guardian.json', 'tools.jsonl']) {
    const path = join(root, name)
    const bytes = text(path)
    writeFileSync(path, bytes + ' ')
    await assert.rejects(send())
    writeFileSync(path, bytes)
  }
  assert.deepEqual(writes, [])
  state.interrupt = 'pulls'
  await assert.rejects(send(), /connection-lost/)
  assert.equal((await send()).pr, 9)
  assert.equal((await send()).pr, 9)
  assert.equal((await verify()).status, 'pending')
  state.gate = 'ERROR'
  assert.equal((await verify()).status, 'gate_failed')
  state.gate = 'OK'
  state.check = 'failure'
  assert.equal((await verify()).status, 'checks_blocked')
  state.check = 'success'
  assert.equal((await verify()).status, 'remote_verified')
  state.head = 'c'.repeat(40)
  await assert.rejects(verify())
  await assert.rejects(send())
  assert.deepEqual(writes, ['git/trees', 'git/commits', 'git/refs', 'pulls'])
  assert.deepEqual(calls, ['reproducer', 'surgeon'])
})

test('Guardian recheck preserves failed review, uses no new worker and binds publication to the verified patch', async t => {
  const { ctx, calls, writes, dir, state, publisher } = fixture(t)
  const result = await preview(ctx, { async afterCheckpoint(name) {
    if (name === 'surgeon') rmSync(join(ctx.repo, 'node_modules'))
  } })
  assert.equal(result.status, 'review')
  assert.deepEqual(result.completed, stages.slice(0, 4))
  const root = dir(result.runId)
  const original = () => ['state.json', 'tools.jsonl', 'report.json'].map(file => text(join(root, file)))
  const saved = original()
  symlinkSync(resolve('node_modules'), join(ctx.repo, 'node_modules'), 'dir')
  const retry = () => run(ctx, ['recheck', '--run-id', result.runId])
  const checked = await retry()
  assert.ok(checked.status === 'local_verified' && 'patchHash' in checked && checked.patchHash)
  assert.deepEqual(original(), saved)
  await assert.rejects(retry())
  await assert.rejects(publish(ctx, result.runId, '0'.repeat(64), publisher))
  assert.deepEqual(writes, [])
  state.tree = JSON.parse(text(join(root, 'guardian.json'))).tree
  assert.equal((await publish(ctx, result.runId, checked.patchHash, publisher)).status, 'draft')
  assert.deepEqual(calls, ['reproducer', 'surgeon'])
})

for (const failure of ['lost', 'skip', 'extra', 'edit', 'test', 'project']) {
  test(`fail closed without retry: ${failure}`, async t => {
    const { ctx, calls, writes } = fixture(t, failure)
    const result = await preview(ctx)
    assert.equal(result.status, 'review')
    assert.equal(result.patchHash, undefined)
    assert.equal(result.completed.length, failure === 'project' ? 4 : ['edit', 'test'].includes(failure) ? 3 : 2)
    await assert.rejects(preview(ctx, { resume: result.runId }))
    await assert.rejects(run(ctx, ['recheck', '--run-id', result.runId]))
    assert.deepEqual(calls, result.completed.length === 2 ? ['reproducer'] : ['reproducer', 'surgeon'])
    assert.deepEqual(writes, [])
  })
}
