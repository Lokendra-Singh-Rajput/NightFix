import test from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalSandbox } from '@future-agi/omega-core'
import { investigate } from '../scripts/detective/investigate.ts'
import { hash, original, regression, runRegression, snapshot, source, validateTest } from '../scripts/omega-tirion/fixture.ts'
import { assess, proposedCase, runReproducer } from '../scripts/reproducer/index.ts'

const code = `import test from 'node:test'
import assert from 'node:assert/strict'
import { inclusiveDays } from './days.ts'
test('same day', () => {
  assert.equal(inclusiveDays(4, 4), 1)
})
`
const proposal = { start: 4, end: 4, expected: 1, actual: 0 }
const bug = { number: 934759, state: 'open', title: 'synthetic-private $(touch /tmp/never) inclusiveDays',
  labels: ['bug', 'synthetic-label'], body: 'synthetic-body' }

// Keep both SDK processes, Core supervisor, command construction and independent Node run real.
// Intercept the last spawn boundary: no Tirion executable, provider or GitHub access in these tests.
function offline(t: test.TestContext, edit: (sandbox: LocalSandbox) => Promise<void>, exitCode = 0) {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-reproducer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'detective'))
  const path = join(root, 'detective', 'issue.json')
  writeFileSync(path, JSON.stringify(bug))
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected network request'))
  t.after(() => assert.equal(network.mock.callCount(), 0))
  const worker = t.mock.method(LocalSandbox.prototype, 'run', async function (this: LocalSandbox, _command: Parameters<LocalSandbox['run']>[0]) {
    await edit(this)
    const stdout = JSON.stringify({ exit_code: exitCode, model_steps: 2, outcome: { status: 'completed' },
      final_text: 'synthetic-transcript', exit_classification: exitCode ? 'connection_lost' : 'success' })
    return { exitCode, timedOut: false, stdout, stderr: 'synthetic-stderr' }
  })
  return { root, path, worker }
}

test('one private test-only dispatch produces a real red Node result and a separate successful orchestrator receipt', async t => {
  const { root, path, worker } = offline(t, async sandbox => {
    assert.deepEqual(await sandbox.listFiles('.'), [source])
    assert.equal(await sandbox.readFile(source), original)
    await sandbox.writeFile(regression, code)
  })
  const result = await runReproducer(root)
  assert.equal(worker.mock.callCount(), 1)
  const [command] = worker.mock.calls[0].arguments
  assert.match(command.command, /(^|\/)tirion$/)
  assert.equal(command.timeoutMs, 160_000)
  assert.match(command.args!.join(' '), /--access workspace --shell-sandbox required --mode build --prompt-permission-mode fail-on-ask --no-subagents/)
  assert.match(command.args!.join(' '), /--timeout 150 --allow-tool read_slice --allow-tool apply_patch --allow-tool write_file$/)
  assert.match(String(command.stdin), /assert.equal\(inclusiveDays\(4, 4\), 1\)/)
  assert.equal(result.status, 'reproduced', JSON.stringify(result))
  assert.deepEqual(result.proposal, proposal)
  assert.equal(result.orchestratorExitCode, 0)
  assert.equal(result.testExitCode, 1)
  assert.equal(result.outcome, 'assertion: expected 1, actual 0')
  assert.deepEqual([result.tests, result.passed, result.failed, result.skipped], [1, 0, 1, 0])
  assert.equal(result.sourceHash, hash(original))
  assert.equal(result.testHash, hash(code))
  assert.ok(result.processId && result.sessionId && result.startedAt <= result.finishedAt)
  const dir = join(root, 'reproducer', result.runId)
  assert.deepEqual(readdirSync(root).sort(), ['detective', 'reproducer'])
  assert.deepEqual(readdirSync(dir).sort(), [regression, 'receipt.json'])
  assert.equal(readFileSync(join(dir, regression), 'utf8'), code)
  const receipt = readFileSync(join(dir, 'receipt.json'), 'utf8')
  assert.deepEqual(JSON.parse(receipt), result)
  for (const name of [regression, 'receipt.json']) assert.equal(statSync(join(dir, name)).mode & 0o077, 0)
  const metadata = readFileSync(join(root, 'detective', `${result.detectiveRunId}.json`), 'utf8')
  const exposed = command.stdin + receipt + metadata
  assert.doesNotMatch(exposed, /synthetic|934759|touch|\/tmp|github|inference|observations|count gaps|end - start/i)
  assert.ok(!exposed.includes(root))
  assert.equal(readFileSync(path, 'utf8'), JSON.stringify(bug))
})

test('no diagnosis never dispatches and each attempt has its own private receipt', async t => {
  const { root, path, worker } = offline(t, async () => assert.fail('unexpected worker'))
  const ids = new Set<string>()
  for (const item of [{ ...bug, state: 'closed' }, { ...bug, title: 'other' }, null]) {
    writeFileSync(path, JSON.stringify(item))
    const result = await runReproducer(root)
    assert.equal(result.status, 'failed')
    assert.match(result.reason, item ? /did not diagnose/ : /Invalid local Detective input/)
    assert.equal(result.orchestratorExitCode, 1)
    assert.deepEqual(readdirSync(join(root, 'reproducer', result.runId)), ['receipt.json'])
    ids.add(result.runId)
  }
  assert.equal(ids.size, 3)
  assert.equal(worker.mock.callCount(), 0)
})

test('rejects stale identity, wrong contract, unobserved and non-numeric proposals before task construction', () => {
  const report = investigate('inclusiveDays', original)
  assert.equal(report.status, 'likely-cause')
  const { observations } = report
  for (const change of [{ file: 'other.ts' }, { functionName: 'other' }, { sourceHash: hash('stale') },
    { contract: 'other' }, { checks: [] }]) {
    assert.throws(() => proposedCase({ ...report, observations: { ...observations, ...change } } as typeof report))
  }
  for (const change of [{ expected: 0 }, { actual: 1 }, { end: 5 }, { start: 6, end: 6 }, { start: '4', end: '4' }]) {
    assert.throws(() => proposedCase({ ...report, proposedRegression: { ...proposal, ...change } } as typeof report))
  }
  for (const day of [0, -1, 1.5, 10, Infinity, 8]) {
    const alternate = { ...proposal, start: day, end: day }
    const input: typeof report = { ...report, observations: { ...observations, checks: [alternate] }, proposedRegression: alternate }
    if (day === 8) assert.deepEqual(proposedCase(input), alternate)
    else assert.throws(() => proposedCase(input))
  }
})

for (const [name, edit, reason] of [
  ['a different same-day case', (s: LocalSandbox) => s.writeFile(regression, code.replace('4, 4', '3, 3')), /proposed case/],
  ['an altered source', async (s: LocalSandbox) => {
    await s.writeFile(regression, code)
    await s.writeFile(source, original + '\n')
  }, /original source/],
  ['an extra file', async (s: LocalSandbox) => {
    await s.writeFile(regression, code)
    await s.writeFile('extra.ts', '')
  }, /Unexpected fixture/],
  ['a skipped test', (s: LocalSandbox) => s.writeFile(regression, code.replace('test(', 'test.skip(')), /structure/]
] as const) {
  test(`rejects ${name} without accepting test evidence`, async t => {
    const { root, worker } = offline(t, edit)
    const result = await runReproducer(root)
    assert.equal(worker.mock.callCount(), 1)
    assert.equal(result.status, 'failed')
    assert.match(result.reason, reason)
    assert.ok(!('testExitCode' in result))
    assert.deepEqual(readdirSync(join(root, 'reproducer', result.runId)), ['receipt.json'])
  })
}

test('connection loss on untouched files cannot trigger a second model attempt', async t => {
  const { root, worker } = offline(t, async () => {}, 75)
  const result = await runReproducer(root)
  assert.equal(worker.mock.callCount(), 1)
  assert.equal(result.status, 'failed')
  assert.equal(result.reason, 'Tirion lost provider connection')
  assert.doesNotMatch(JSON.stringify(result), /synthetic/)
})

test('exact fixture grammar rejects wrong expected, syntax errors, extra code, unsafe imports and links', t => {
  validateTest(code.replaceAll("'", '"').replaceAll('\n', '\r\n').replace('equal', 'strictEqual'), proposal)
  for (const invalid of [code.replace('), 1)', '), 2)'), code.replace('4, 4', '4, 5'),
    code.replace('inclusiveDays(4, 4)', '0'), code.replace('=>', '= >'), code.replace('assert.equal', 'assert.fail'),
    code.replace('node:test', 'node:fs'), code.replace('./days.ts', './days .ts'), code.replace('import test', 'importtest'),
    code.replace('node:test\'\n', 'node:test\' '), code + ';;', code + '\nprocess.exit(1)', code + '\n// secret',
    code.replace('test(', 'test.todo('), code.replace('assert.equal', 'assert.equal(1, 1); assert.equal')]) {
    assert.throws(() => validateTest(invalid, proposal), invalid)
  }
  const dir = mkdtempSync(join(tmpdir(), 'nightfix-link-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, source), original)
  linkSync(join(dir, source), join(dir, regression))
  assert.throws(() => snapshot(dir), /link/)
})

test('a real unexpected pass, setup error and syntax failure are not reproductions', t => {
  const dir = mkdtempSync(join(tmpdir(), 'nightfix-verdict-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, regression), code)
  assert.equal(assess(runRegression(dir)).status, 'failed') // missing module
  writeFileSync(join(dir, source), 'export const inclusiveDays = () => 1')
  const pass = assess(runRegression(dir))
  assert.equal(pass.status, 'failed')
  assert.equal(pass.testExitCode, 0)
  assert.equal(pass.orchestratorExitCode, 1)
  assert.match(pass.reason, /unexpectedly/)
  writeFileSync(join(dir, source), 'export const inclusiveDays = () => 2')
  assert.equal(assess(runRegression(dir)).status, 'failed') // wrong actual
  writeFileSync(join(dir, regression), 'invalid {')
  assert.equal(assess(runRegression(dir)).status, 'failed')
})
