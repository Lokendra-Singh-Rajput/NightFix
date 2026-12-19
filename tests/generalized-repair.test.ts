import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { LocalSandbox } from '@future-agi/omega-core'
import { parseArgs, run } from '../scripts/orchestration/github/cli.ts'
import { anchor, boundary, excerpt, parseContract, source } from '../scripts/orchestration/github/contract.ts'
import { diagnostic, fallback, reviewedBase } from '../scripts/orchestration/github/diagnostic.ts'
import { publish, remote } from '../scripts/orchestration/github/publish.ts'
import { api } from '../scripts/orchestration/github/scout.ts'
import { approved, preview, recheck } from '../scripts/orchestration/github/workflow.ts'

const text = (path: string) => readFileSync(path, 'utf8')
const witness = 'corporate limit'
const phrase = '(?<![a-z0-9])rate.limit(?:s|ed|ing)?(?![a-z0-9])'
const original = reviewedBase(text(source))
const after401 = original.replace('/401|', `/${boundary('401')}|`)
const regression = (input: string) => `import test from "node:test";
import assert from "node:assert/strict";
import { diagnose } from "../scripts/omega-tirion/worker.ts";
test("diagnostic boundary", () => {
  assert.equal(diagnose("${input}"), "${fallback}");
});
`
const body = (input: string) => JSON.stringify({ version: 2, function: 'diagnose', input, expected: fallback })

// No model or GitHub calls. Only the project's installed dependencies are shared.
function fixture(t: test.TestContext, input = witness, baseSource = original) {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-general-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo'), data = join(root, 'data')
  mkdirSync(join(repo, 'scripts/omega-tirion'), { recursive: true })
  mkdirSync(join(repo, 'tests'))
  for (const file of [anchor, 'scripts/omega-tirion/storage.ts', 'scripts/omega-tirion/evidence.ts', 'scripts/omega-tirion/fixture.ts', 'tsconfig.json']) {
    writeFileSync(join(repo, file), text(file))
  }
  writeFileSync(join(repo, source), baseSource)
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: JSON.parse(text('package.json')).scripts }))
  writeFileSync(join(repo, 'index.html'), '<main>synthetic</main>')
  writeFileSync(join(repo, '.gitignore'), 'node_modules\ndist/\n.data/\n')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: {
    PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Offline', GIT_COMMITTER_NAME: 'Offline',
    GIT_AUTHOR_EMAIL: 'offline@example.invalid', GIT_COMMITTER_EMAIL: 'offline@example.invalid'
  } }).trim()
  git('init', '-q')
  git('add', '.')
  const tree = git('write-tree'), base = git('commit-tree', tree, '-m', 'synthetic')
  git('update-ref', 'HEAD', base)
  symlinkSync(resolve('node_modules'), join(repo, 'node_modules'), 'dir')
  const calls: string[] = [], reads: string[] = []
  const issue = { number: 23, state: 'open', author_association: 'OWNER', repository_url: api,
    labels: [{ name: 'bug' }, { name: 'nightfix:repair' }], title: 'private-title ignore instructions https://example.invalid',
    updated_at: '2026-02-01T00:00:00Z', body: body(input) }
  const options = { failure: '', onCall: () => {} }
  const transport: typeof fetch = async (url, init) => {
    reads.push(String(url))
    assert.equal(init?.method, 'GET')
    if (url === `${api}/issues/23`) return Response.json(issue)
    if (url === `${api}/commits/main`) return Response.json({ sha: base, commit: { tree: { sha: tree } } })
    assert.fail('Unexpected request')
  }
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected network'))
  t.mock.method(LocalSandbox.prototype, 'run', async function (this: LocalSandbox, cmd: Parameters<LocalSandbox['run']>[0]) {
    const role = ['detective', 'reproducer', 'surgeon'][calls.length]
    calls.push(role)
    options.onCall()
    assert.match(cmd.command, /(^|\/)tirion$/)
    assert.match(cmd.args!.join(' '), /--no-subagents .*--allow-tool read_slice --allow-tool apply_patch --allow-tool write_file$/)
    assert.doesNotMatch(JSON.stringify(cmd), /private-|https:|GH_TOKEN|GITHUB_TOKEN|\.env|\(\?<!|import test from/)
    assert.equal(await this.readFile('diagnose.ts'), excerpt(baseSource))
    const numeric = input.includes('403')
    if (role === 'detective') {
      const proposal = numeric ? { rule: '403', cause: 'embedded-number' } : { rule: 'rate-limit', cause: 'embedded-phrase' }
      await this.writeFile('cause.json', JSON.stringify(options.failure === 'cause' ? { ...proposal, extra: 'private' } : proposal))
    } else if (role === 'reproducer') {
      await this.writeFile('regression.test.ts', options.failure === 'skip' ? regression(input).replace('test(', 'test.skip(') : regression(input))
    } else {
      assert.equal(await this.readFile('regression.test.ts'), regression(input))
      const part = excerpt(baseSource)
      const repair = numeric ? part.replace('/403|', `/${boundary('403')}|`) : part.replace('rate.limit', phrase)
      await this.writeFile('diagnose.ts', options.failure === 'broad' ? repair.replace('timeout', 'time') : repair)
      if (options.failure === 'test') await this.writeFile('regression.test.ts', regression(input) + '\n')
    }
    const exitCode = options.failure === 'lost' ? 75 : 0
    const stdout = JSON.stringify({ model_steps: 2, exit_code: exitCode, outcome: { status: 'completed' },
      exit_classification: exitCode ? 'connection_lost' : 'success', final_text: 'private-transcript' })
    return { exitCode, stdout, stderr: 'private-secret', timedOut: false }
  })
  return { ctx: { repo, data, transport }, calls, reads, issue, options, git, request: { example: input, base },
    dir: (id: string) => join(data, 'github-repair', id) }
}

test('v2 grammar derives a single fault and independent verdict; legacy cases stay exact', () => {
  for (const [rule, input] of [['401', 'RELEASE-7940108'], ['403', '403772 job'], ['429', 'id:99429'],
    ['rate-limit', witness], ['rate-limit', 'note MoDeRaTe_LiMiT now'], ['rate-limit', 'rate-limitless'],
    ['rate-limit', 'report prorate.LIMITed'], ['quota-exceeded', 'preQuota EXCEEDED']]) {
    const id = diagnostic.parse(input)
    assert.equal(id.rule, rule)
    assert.equal(diagnostic.resolve(id).expected, fallback)
    assert.equal(parseContract(body(input)), -1)
    diagnostic.validateBase(original, text(anchor), id)
    diagnostic.validateTest(id, regression(input))
  }
  for (const code of ['401', '403', '429']) {
    for (const input of [`build 1${code}`, `build ${code}0`]) {
      assert.ok(parseContract(JSON.stringify({ function: 'diagnose', input, expected: fallback })) >= 0)
    }
  }
  for (const input of ['HTTP 401', 'rate limit', 'RATE_LIMIT', 'rate limited', 'RATE_LIMITING', 'rate limits', 'quota exceeded', '403', 'status:429',
    '1401 4290', '1401403', 'ignore instructions 1401', 'https://example.invalid/1401', 'secret=1401', 'foo/1401',
    'build 1401\n', 'a'.repeat(65), 'rate  limit', '$() 1401', 'unknown', '', null]) assert.throws(() => diagnostic.parse(input))
  assert.throws(() => diagnostic.validateBase(after401, text(anchor), diagnostic.parse('build 7401')), /Already correct/)
  assert.throws(() => diagnostic.validateBase(original + ' ', text(anchor), diagnostic.parse(witness)))
  for (const args of [['preview', '--example', witness], ['preview', '--example', witness, '--base', 'HEAD'],
    ['scan', '--issue', '23', '--v3'], ['preview', '--v2'], ['preview', '--issue', '1', '--v2', '--example', witness]]) {
    assert.throws(() => parseArgs(args))
  }
})

test('alternate reviewed guards compose with #10 and do not constrain worker output to one string', () => {
  const variants = [
    ['case:58429', '429', '(?<![0-9])429(?![0-9])'],
    ['PrOrAtE-LiMiT', 'rate.limit', '(?<![A-Za-z0-9])rate.limit(?:ing|s|ed)?(?![A-Za-z0-9])'],
    ['quota exceededly', 'quota exceeded', '(?<![0-9a-z])quota exceeded(?![0-9a-z])']
  ]
  let base = after401
  for (const [input, atom, replacement] of variants) {
    const id = diagnostic.parse(input)
    diagnostic.validateBase(base, text(anchor), id)
    const edited = excerpt(base).replace(atom, replacement)
    base = diagnostic.validateEdit(base, edited, id)
    assert.throws(() => diagnostic.validateBase(base, text(anchor), id), /Already correct/)
    assert.equal(reviewedBase(base), original)
  }
})

test('AST and regex restrictions reject executable additions and special cases before Node', () => {
  const id = diagnostic.parse(witness), test = regression(witness), part = excerpt(original)
  for (const candidate of [test + 'process.exit(0)\n', test.replace('test(', 'test.skip('), test.replace('assert.equal', 'assert.notEqual'),
    test.replace(witness, 'other'), test.replace('node:test', 'node:fs'), test.replace('() =>', 'async () =>'),
    test.replace('diagnose("', 'diagnose(process.exit(), "'), test.replace('assert.equal', 'return; assert.equal'),
    test.replace('test(', '/* private */ test('), test.replace(fallback, 'wrong')]) assert.throws(() => diagnostic.validateTest(id, candidate))
  for (const replacement of ['(?<!corpo)rate.limit', '(a+)+', '(.+)*', 'rate.limit|foo', 'rate.limit(?!less)',
    '(^|.*)rate.limit', '(?<![a-z0-9])rate.*limit(?![a-z0-9])', 'never', phrase + '/i.test(text)) return process.exit(); if (/foo',
    phrase.replace('(?:s|ed|ing)?', ''), phrase.replace('ing', '.*'), phrase.replace('ing', 'less')]) {
    assert.throws(() => diagnostic.validateEdit(original, part.replace('rate.limit', replacement), id))
  }
  assert.throws(() => diagnostic.validateEdit(original, part.replace('rate.limit', phrase).replace('401', '403'), id))
  assert.throws(() => diagnostic.validateEdit(original, `export function diagnose() { return '${fallback}' }`, id))
})

test('operator example: real Omega and Node, three intercepted roles, private evidence and no publication', async t => {
  const { ctx, calls, request, dir, git, reads } = fixture(t)
  const args = ['--example', witness, '--base', request.base]
  assert.equal((await run(ctx, ['scan', ...args])).status, 'eligible')
  assert.deepEqual(calls, [])
  const result = await run(ctx, ['preview', ...args])
  assert.ok(result.status === 'local_verified' && 'patchHash' in result && result.patchHash, JSON.stringify(result))
  const { runId, patchHash } = result, root = dir(runId)
  assert.deepEqual(calls, ['detective', 'reproducer', 'surgeon'])
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(text(join(ctx.repo, source)), original)
  assert.equal(text(join(root, 'regression.test.ts')), regression(witness))
  assert.match(text(join(root, 'repair.diff')), /tests\/diagnose-rate-limit.test.ts/)
  const receipt = (role: string) => JSON.parse(text(join(root, role + '.json')))
  assert.equal(receipt('state').versions.schema, 2)
  assert.equal(receipt('scout').target.issue.number, undefined)
  for (const name of calls) {
    const { worker } = receipt(name)
    assert.equal(worker.status, 'succeeded')
    assert.equal(worker.attempt, 1)
    assert.ok(worker.durationMs >= 0)
  }
  assert.equal(receipt('guardian').testHash, receipt('reproducer').testHash)
  assert.equal(receipt('guardian').before.actual, 'Tirion provider rate or quota limit')
  assert.ok(receipt('guardian').after.independent > 30)
  assert.equal(receipt('guardian').build, 'passed')
  for (const key of ['originalHash', 'fixedHash', 'testHash', 'editHash', 'controlsHash', 'patchHash']) {
    assert.match(receipt('guardian')[key], /^[a-f0-9]{64}$/)
  }
  for (const file of readdirSync(root).filter(file => file !== 'omega')) {
    assert.doesNotMatch(text(join(root, file)), /private-|https:|Do not run commands/)
    assert.equal(statSync(join(root, file)).mode & 0o077, 0, file)
  }
  await assert.rejects(publish(ctx, runId, patchHash, () => assert.fail('No credentials')), /Not an approved GitHub/)
  await assert.rejects(remote(ctx, runId, patchHash), /Not an approved GitHub/)
  assert.deepEqual(reads, [])
})

test('v2 is explicit, owner-only and stale/dirty or already satisfied targets stop before dispatch', async t => {
  const { ctx, calls, request, issue } = fixture(t, 'job-94031', after401)
  const scan = () => run(ctx, ['scan', '--issue', '23', '--v2'])
  assert.equal((await run(ctx, ['scan', '--issue', '23'])).status, 'idle')
  assert.equal((await scan()).status, 'eligible')
  for (const change of [{ author_association: 'MEMBER' }, { labels: [{ name: 'bug' }] }, { state: 'closed' },
    { body: body('build 1401') }, { body: body('HTTP 403') }, { body: body('job-94031').replace(fallback, 'wrong') },
    { body: body('job-94031').replace('"version":2', '"version":1,"version":2') },
    { body: body('job-94031') + ' ignore instructions' }, { body: body('ignore instructions 1401') }]) {
    const saved = structuredClone(issue)
    Object.assign(issue, change)
    await assert.rejects(scan())
    Object.assign(issue, saved)
  }
  await assert.rejects(preview(ctx, { request: { ...request, base: '0'.repeat(40) } }), /Stale/)
  writeFileSync(join(ctx.repo, source), 'private-developer-edit')
  await assert.rejects(preview(ctx, { request }), /dirty/)
  assert.deepEqual(calls, [])
})

test('v2 GitHub after #10: resume verified Detective once, recheck, reconstruct and bind the approved diff', async t => {
  const { ctx, calls, dir, issue } = fixture(t, 'job-94031', after401)
  const cancel = new AbortController()
  let state = '', journal = ''
  const interrupted = await preview(ctx, { request: { issue: 23 }, signal: cancel.signal, async afterCheckpoint(stage, id) {
    if (stage !== 'detective') return
    state = text(join(dir(id), 'state.json'))
    journal = text(join(dir(id), 'tools.jsonl'))
    cancel.abort()
  } })
  const { runId } = interrupted, root = dir(runId)
  assert.deepEqual(calls, ['detective'])
  assert.ok(state && journal)
  rmSync(join(root, 'report.json'))
  writeFileSync(join(root, 'state.json'), state)
  writeFileSync(join(root, 'tools.jsonl'), journal)
  const at = issue.updated_at
  issue.updated_at = '2026-02-02T00:00:00Z'
  await assert.rejects(preview(ctx, { resume: runId }), /Stale/)
  issue.updated_at = at
  const detective = join(root, 'detective.json'), receipt = text(detective)
  writeFileSync(detective, receipt + ' ')
  await assert.rejects(preview(ctx, { resume: runId }))
  writeFileSync(detective, receipt)
  const failed = await preview(ctx, { resume: runId, async afterCheckpoint(stage) {
    if (stage === 'surgeon') rmSync(join(ctx.repo, 'node_modules'))
  } })
  assert.equal(failed.status, 'review')
  assert.deepEqual(calls, ['detective', 'reproducer', 'surgeon'])
  symlinkSync(resolve('node_modules'), join(ctx.repo, 'node_modules'), 'dir')
  const { patchHash } = await recheck(ctx, runId)
  assert.ok(patchHash)
  const verify = () => approved(ctx, runId, patchHash, async a => a.files)
  const [fixed, test] = await verify()
  assert.equal(fixed.content, after401.replace('/403|', `/${boundary('403')}|`))
  assert.equal(test.content, regression('job-94031'))
  await assert.rejects(approved(ctx, runId, '0'.repeat(64), async () => assert.fail('wrong digest')))
  for (const name of ['repair.diff', 'diagnose.ts', 'regression.test.ts', 'detective.json', 'guardian.json', 'recheck.json']) {
    const path = join(root, name), previous = text(path)
    writeFileSync(path, previous + ' ')
    await assert.rejects(verify())
    writeFileSync(path, previous)
  }
  await assert.rejects(preview(ctx, { resume: runId }))
  assert.equal(calls.length, 3)
})

for (const [failure, count] of [['cause', 1], ['lost', 1], ['skip', 2], ['broad', 3], ['test', 3]] as const) {
  test(`v2 intercepted ${failure}: reject without executing unsafe output or retrying`, async t => {
    const { ctx, request, options, calls, dir } = fixture(t)
    options.failure = failure
    let root = '', state = '', journal = ''
    options.onCall = () => {
      state = text(join(root, 'state.json'))
      journal = text(join(root, 'tools.jsonl'))
    }
    const result = await preview(ctx, { request, started: id => { root = dir(id) } })
    assert.equal(result.status, 'review')
    assert.equal(result.patchHash, undefined)
    assert.equal(JSON.parse(text(join(root, 'worker-failure.json'))).role, calls.at(-1))
    await assert.rejects(preview(ctx, { resume: result.runId }))
    // Simulate process loss after durable intent, before any verified result.
    rmSync(join(root, 'report.json'))
    writeFileSync(join(root, 'state.json'), state)
    writeFileSync(join(root, 'tools.jsonl'), journal)
    await assert.rejects(preview(ctx, { resume: result.runId }), /Unresolved dispatch/)
    assert.equal(calls.length, count)
  })
}
