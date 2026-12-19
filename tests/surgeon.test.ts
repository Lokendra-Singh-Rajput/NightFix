import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalSandbox } from '@future-agi/omega-core'
import { hash, original, patch, regression, source } from '../scripts/omega-tirion/fixture.ts'
import { uuid } from '../scripts/omega-tirion/storage.ts'
import { runReproducer } from '../scripts/reproducer/index.ts'
import { parseArgs, runSurgeon } from '../scripts/surgeon/index.ts'

const code = `import test from 'node:test'
import assert from 'node:assert/strict'
import { inclusiveDays } from './days.ts'
test('same day', () => { assert.equal(inclusiveDays(4, 4), 1) })
`.replaceAll('\n', '\r\n')
const fixed = original.replace('end - start', 'end - start + 1')
const proposal = { start: 4, end: 4, expected: 1, actual: 0 }

// Intercept only the command boundary; exercise the SDK, supervisor and restricted Node runs.
function offline(t: test.TestContext, edit: (sandbox: LocalSandbox) => Promise<void>,
  { exitCode = 0, timedOut = false, modelSteps = 2, stderr = 'synthetic-private' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-surgeon-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected network request'))
  t.after(() => assert.equal(network.mock.callCount(), 0))
  const worker = t.mock.method(LocalSandbox.prototype, 'run', async function (this: LocalSandbox, _command: Parameters<LocalSandbox['run']>[0]) {
    await edit(this)
    const stdout = JSON.stringify({ exit_code: exitCode, model_steps: modelSteps, outcome: { status: 'completed' },
      final_text: 'synthetic-transcript', exit_classification: exitCode === 75 ? 'connection_lost' : 'success' })
    return { exitCode, timedOut, stdout, stderr }
  })
  return { root, worker }
}

function seed(root: string) {
  const id = randomUUID()
  const dir = join(root, 'reproducer', id)
  mkdirSync(dir, { recursive: true })
  const testPath = join(dir, regression)
  const receiptPath = join(dir, 'receipt.json')
  const receipt = { runId: id, mode: 'local-demo', detectiveRunId: randomUUID(), processId: `agent_process_${randomUUID()}`,
    sessionId: `subagent_session_${randomUUID()}`, modelSteps: 2, proposal, startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(), sourceHash: hash(original), testHash: hash(code), status: 'reproduced',
    orchestratorExitCode: 0, testExitCode: 1, tests: 1, passed: 0, failed: 1, skipped: 0, outcome: 'assertion: expected 1, actual 0' }
  writeFileSync(testPath, code)
  writeFileSync(receiptPath, JSON.stringify(receipt) + '\n')
  return { dir, id, testPath, receiptPath, receipt }
}

async function rejected(root: string, id: string, signal?: AbortSignal) {
  const result = await runSurgeon(root, id, signal)
  assert.equal(result.status, 'failed')
  assert.equal(result.orchestratorExitCode, 1)
  const dir = join(root, 'surgeon', result.runId)
  assert.deepEqual(readdirSync(dir), ['receipt.json'])
  const saved = readFileSync(join(dir, 'receipt.json'), 'utf8')
  assert.deepEqual(JSON.parse(saved), result)
  assert.doesNotMatch(saved, /synthetic|\/tmp|Error:|days\.test\.ts/)
  assert.ok(!saved.includes(root))
  return result.reason
}

test('real offline Reproducer handoff, one repair dispatch, actual red to green, private immutable evidence', async t => {
  const { root, worker } = offline(t, async sandbox => {
    assert.equal(await sandbox.readFile(source), original)
    const files = await sandbox.listFiles('.')
    if (files.length === 1) return sandbox.writeFile(regression, code)
    assert.deepEqual(files.sort(), [regression, source])
    assert.equal(await sandbox.readFile(regression), code)
    await sandbox.writeFile(source, fixed)
  })
  const detective = join(root, 'detective')
  mkdirSync(detective)
  writeFileSync(join(detective, 'issue.json'), JSON.stringify({ number: 38121, state: 'open',
    title: 'synthetic-private inclusiveDays', labels: ['bug'], body: 'synthetic-body' }))
  const red = await runReproducer(root)
  assert.equal(red.status, 'reproduced')
  rmSync(detective, { recursive: true }) // Surgeon must not need the issue or Detective storage.
  worker.mock.resetCalls()
  const input = join(root, 'reproducer', red.runId)
  const raw = readFileSync(join(input, 'receipt.json'), 'utf8')
  const result = await runSurgeon(root, red.runId)
  assert.equal(result.status, 'fixed', JSON.stringify(result))
  assert.equal(worker.mock.callCount(), 1)
  const [command] = worker.mock.calls[0].arguments
  assert.match(command.command, /(^|\/)tirion$/)
  assert.equal(command.timeoutMs, 160_000)
  assert.match(command.args!.join(' '), /--access workspace --shell-sandbox required --mode build --prompt-permission-mode fail-on-ask --no-subagents/)
  assert.match(command.args!.join(' '), /--timeout 150 --allow-tool read_slice --allow-tool apply_patch --allow-tool write_file$/)
  const prompt = String(command.stdin)
  assert.match(prompt, /return expression only/)
  assert.match(prompt, /\(4, 4\).*1, not 0/)
  for (const value of [red.runId, red.sessionId, red.processId, red.detectiveRunId, code, raw, root]) assert.ok(!prompt.includes(value))
  assert.equal(result.orchestratorExitCode, 0)
  assert.ok(uuid.test(result.runId) && result.runId !== red.runId)
  assert.equal(result.reproducerRunId, red.runId)
  assert.equal(result.reproducerReceiptHash, hash(raw))
  assert.deepEqual(result.proposal, proposal)
  assert.equal(result.sourceHash, hash(original))
  assert.equal(result.fixedHash, hash(fixed))
  assert.equal(result.testHash, hash(code))
  assert.equal(result.worker.attempt, 1)
  assert.equal(result.worker.modelSteps, 2)
  assert.ok(result.worker.sessionId && result.processId && result.startedAt <= result.finishedAt && result.durationMs >= 0)
  const { durationMs: redMs, ...before } = result.before
  const { durationMs: greenMs, ...after } = result.after
  assert.ok(redMs >= 0 && greenMs >= 0)
  assert.deepEqual(before, { tests: 1, passed: 0, failed: 1, skipped: 0, exitCode: 1, rangeChecks: 0, outcome: 'assertion: expected 1, actual 0' })
  assert.deepEqual(after, { tests: 1, passed: 1, failed: 0, skipped: 0, exitCode: 0, rangeChecks: 3, outcome: 'pass' })
  assert.equal(readFileSync(join(input, 'receipt.json'), 'utf8'), raw)
  assert.equal(readFileSync(join(input, regression), 'utf8'), code)
  assert.deepEqual(readdirSync(root).sort(), ['reproducer', 'surgeon'])
  const dir = join(root, 'surgeon', result.runId)
  assert.deepEqual(readdirSync(dir).sort(), ['fix.diff', 'fixed.ts', 'receipt.json'])
  for (const name of ['', ...readdirSync(dir)]) assert.equal(statSync(join(dir, name)).mode & 0o077, 0)
  assert.equal(readFileSync(join(dir, 'fixed.ts'), 'utf8'), fixed)
  const diff = readFileSync(join(dir, 'fix.diff'), 'utf8')
  assert.equal(diff, patch(source, original, fixed))
  assert.equal(result.patchHash, hash(diff))
  const saved = readFileSync(join(dir, 'receipt.json'), 'utf8')
  assert.deepEqual(JSON.parse(saved), result)
  assert.doesNotMatch(saved + prompt + diff, /synthetic|node:test|\/tmp|detective|github/i)
  assert.doesNotMatch(prompt, /38121/)
  assert.ok(!saved.includes(root))
})

test('only the explicit local UUID can select a Reproducer run; never fall back to another run', async t => {
  const { root, worker } = offline(t, async () => assert.fail('unexpected worker'))
  const { id } = seed(root)
  const args = ['--local-demo', '--run-id', id]
  assert.equal(parseArgs(args), id)
  for (const invalid of [[], ['--local-demo'], args.slice(1), [...args, '--run-id', id], ['--local-demo', id]]) {
    assert.throws(() => parseArgs(invalid))
  }
  for (const value of ['', 'latest', '.', '..', `../${id}`, `${id}/`, `${id}\n`, `${root}/${id}`, id.slice(1)]) {
    assert.throws(() => parseArgs(['--local-demo', '--run-id', value]))
    await assert.rejects(runSurgeon(root, value))
  }
  assert.deepEqual(readdirSync(root), ['reproducer'])
  await rejected(root, randomUUID())
  assert.equal(worker.mock.callCount(), 0)
})

test('strict handoff schema, successful red verdict and exact proposed case are mandatory before dispatch', async t => {
  const { root, worker } = offline(t, async () => assert.fail('unexpected worker'))
  const { id, testPath, receiptPath, receipt } = seed(root)
  for (const change of [{ mode: 'github' }, { runId: randomUUID() }, { detectiveRunId: '../synthetic' },
    { processId: 'synthetic' }, { sessionId: 42 }, { modelSteps: 0 }, { startedAt: 'bad' }, { finishedAt: '2000-01-01T00:00:00.000Z' },
    { sourceHash: hash(fixed) }, { testHash: hash('') }, { status: 'failed' }, { orchestratorExitCode: 1 }, { testExitCode: 0 },
    { tests: 2 }, { passed: 1 }, { failed: 0 }, { skipped: 1 }, { outcome: 'pass' }, { proposal: undefined },
    { proposal: { ...proposal, actual: 1 } }, { proposal: { ...proposal, start: '4' } }, { proposal: { ...proposal, path: '../synthetic' } },
    { prompt: 'synthetic-private' }, { status: undefined }]) {
    writeFileSync(receiptPath, JSON.stringify({ ...receipt, ...change }))
    await rejected(root, id)
  }
  for (const raw of ['{synthetic', 'null', '[]', ' '.repeat(8193) + JSON.stringify(receipt),
    JSON.stringify(receipt).replace('{', '{"status":"failed",')]) {
    writeFileSync(receiptPath, raw)
    await rejected(root, id)
  }
  for (const text of [code.replace('4, 4', '3, 3'), code.replace('test(', 'test.skip('), code + 'process.exit(0)', ' '.repeat(2049) + code]) {
    writeFileSync(testPath, text)
    writeFileSync(receiptPath, JSON.stringify({ ...receipt, testHash: hash(text) }))
    await rejected(root, id)
  }
  const alternate = code.replace('4, 4', '5, 5')
  writeFileSync(testPath, alternate)
  writeFileSync(receiptPath, JSON.stringify({ ...receipt, testHash: hash(alternate), proposal: { ...proposal, start: 5, end: 5 } }))
  await rejected(root, id)
  assert.equal(worker.mock.callCount(), 0)
})

test('a claimed red receipt cannot turn a Node setup failure into an assertion failure', async t => {
  const { root, worker } = offline(t, async () => assert.fail('unexpected worker'))
  const { id, testPath, receiptPath, receipt } = seed(root)
  // The lexical test filter allows whitespace here, but JS forbids a line break before =>.
  const invalid = code.replace('() =>', '()\n=>')
  writeFileSync(testPath, invalid)
  writeFileSync(receiptPath, JSON.stringify({ ...receipt, testHash: hash(invalid) }))
  assert.match(await rejected(root, id), /Could not reproduce/)
  assert.equal(worker.mock.callCount(), 0)
})

test('changing the handoff during repair invalidates the result, even with a working fix', async t => {
  const { root, worker } = offline(t, async sandbox => {
    await sandbox.writeFile(source, fixed)
    writeFileSync(receiptPath, JSON.stringify({ ...receipt, sessionId: `subagent_session_${randomUUID()}` }))
  })
  const { id, receiptPath, receipt } = seed(root)
  assert.match(await rejected(root, id), /evidence changed/)
  assert.equal(worker.mock.callCount(), 1)
})

test('reject missing, linked, nonregular and extra artifacts, including symlinked directories', async t => {
  const { root, worker } = offline(t, async () => assert.fail('unexpected worker'))
  for (const name of ['receiptPath', 'testPath'] as const) {
    const input = seed(root)
    const path = input[name]
    const elsewhere = join(root, name)
    renameSync(path, elsewhere)
    await rejected(root, input.id)
    symlinkSync(elsewhere, path)
    await rejected(root, input.id)
    rmSync(path)
    linkSync(elsewhere, path)
    await rejected(root, input.id)
    rmSync(path)
    mkdirSync(path)
    await rejected(root, input.id)
  }
  const { dir, id } = seed(root)
  writeFileSync(join(dir, 'extra'), 'synthetic')
  await rejected(root, id)
  rmSync(join(dir, 'extra'))
  for (const path of [dir, join(root, 'reproducer')]) {
    renameSync(path, path + '-moved')
    symlinkSync(path + '-moved', path)
    await rejected(root, id)
    rmSync(path)
    renameSync(path + '-moved', path)
  }
  assert.equal(worker.mock.callCount(), 0)
})

for (const [name, edit, reason] of [
  ['unchanged source', async () => {}, /Missing change/],
  ['wrong arithmetic', (s: LocalSandbox) => s.writeFile(source, original.replace('end - start', 'start - end')), /did not pass/],
  ['constant answer', (s: LocalSandbox) => s.writeFile(source, original.replace('end - start', '1')), /range checks/],
  ['extra statement', (s: LocalSandbox) => s.writeFile(source, fixed + 'process.exit(0)'), /unexpected implementation/],
  ['changed signature spacing', (s: LocalSandbox) => s.writeFile(source, fixed.replace('start:', 'start :')), /return expression/],
  ['mutation operator', (s: LocalSandbox) => s.writeFile(source, fixed.replace('end -', 'end++ -')), /return expression/],
  ['altered test bytes', async (s: LocalSandbox) => {
    await s.writeFile(source, fixed)
    await s.writeFile(regression, code.replaceAll('\r\n', '\n'))
  }, /changed regression/],
  ['extra file', async (s: LocalSandbox) => {
    await s.writeFile(source, fixed)
    await s.writeFile('extra.ts', 'synthetic')
  }, /Unexpected fixture/]
] as const) {
  test(`no repair evidence for ${name}`, async t => {
    const { root, worker } = offline(t, edit)
    const { id, testPath } = seed(root)
    assert.match(await rejected(root, id), reason)
    assert.equal(worker.mock.callCount(), 1)
    assert.equal(readFileSync(testPath, 'utf8'), code)
  })
}

for (const [name, options, reason] of [
  ['authentication failure', { exitCode: 1, stderr: '401 synthetic-private' }, /authentication/],
  ['connection loss', { exitCode: 75 }, /lost provider connection/],
  ['timeout', { timedOut: true }, /timed out/],
  ['no model activity', { modelSteps: 0 }, /successful model result/]
] as const) {
  test(`${name} never retries or accepts an edit`, async t => {
    const { root, worker } = offline(t, s => s.writeFile(source, fixed), options)
    assert.match(await rejected(root, seed(root).id), reason)
    assert.equal(worker.mock.callCount(), 1)
  })
}

test('cancellation before or during dispatch cannot produce a fix', async t => {
  const cancel = new AbortController()
  const { root, worker } = offline(t, async s => {
    await s.writeFile(source, fixed)
    cancel.abort(new Error('synthetic-private'))
  })
  const { id } = seed(root)
  assert.equal(await rejected(root, id, AbortSignal.abort()), 'Cancelled')
  assert.equal(worker.mock.callCount(), 0)
  assert.equal(await rejected(root, id, cancel.signal), 'Cancelled')
  assert.equal(worker.mock.callCount(), 1)
  assert.equal(readdirSync(join(root, 'surgeon')).length, 2)
})
