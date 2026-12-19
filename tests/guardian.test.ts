import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalSandbox } from '@future-agi/omega-core'
import { hash, original, patch, regression, source } from '../scripts/omega-tirion/fixture.ts'
import { parseArgs, runGuardian } from '../scripts/guardian/index.ts'

const regressionCode = `import test from 'node:test'
import assert from 'node:assert/strict'
import { inclusiveDays } from './days.ts'
test('same day', () => { assert.equal(inclusiveDays(4, 4), 1) })
`.replaceAll('\n', '\r\n')
const repaired = original.replace('end - start', 'end - start + 1')

function offline(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-guardian-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const network = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected request'))
  const worker = t.mock.method(LocalSandbox.prototype, 'run', async () => assert.fail('Unexpected worker'))
  t.after(() => {
    assert.equal(network.mock.callCount(), 0)
    assert.equal(worker.mock.callCount(), 0)
  })
  return root
}

// Explicitly synthetic producer receipts; no issue, Detective data, model or live PR.
function seed(root: string, fixed = repaired, code = regressionCode) {
  const id = randomUUID()
  const redId = randomUUID()
  const red = join(root, 'reproducer', redId)
  const dir = join(root, 'surgeon', id)
  mkdirSync(dir, { recursive: true })
  mkdirSync(red, { recursive: true })
  const proposal = { start: 4, end: 4, expected: 1, actual: 0 }
  const startedAt = '2025-01-01T00:00:00.000Z'
  const shared = { mode: 'local-demo', proposal, sourceHash: hash(original), testHash: hash(code), orchestratorExitCode: 0, startedAt }
  const upstream = { ...shared, runId: redId, finishedAt: startedAt, detectiveRunId: randomUUID(),
    processId: `agent_process_${randomUUID()}`, sessionId: `subagent_session_${randomUUID()}`, modelSteps: 1,
    status: 'reproduced', tests: 1, passed: 0, failed: 1, skipped: 0, testExitCode: 1, outcome: 'assertion: expected 1, actual 0' }
  const raw = JSON.stringify(upstream) + '\n'
  writeFileSync(join(red, 'receipt.json'), raw)
  writeFileSync(join(red, regression), code)
  const diff = patch(source, original, fixed)
  const receipt = { ...shared, runId: id, reproducerRunId: redId, reproducerReceiptHash: hash(raw),
    processId: `agent_process_${randomUUID()}`, status: 'fixed', finishedAt: '2025-01-01T00:00:01.000Z', durationMs: 1000,
    worker: { sessionId: `subagent_session_${randomUUID()}`, attempt: 1, modelSteps: 3, durationMs: 500, status: 'succeeded', exitCode: 0 },
    before: { exitCode: 1, tests: 1, passed: 0, failed: 1, skipped: 0, outcome: upstream.outcome, rangeChecks: 0, durationMs: 100 },
    after: { exitCode: 0, tests: 1, passed: 1, failed: 0, skipped: 0, outcome: 'pass', rangeChecks: 3, durationMs: 200 },
    fixedHash: hash(fixed), patchHash: hash(diff) }
  const save = (fields: object) => writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ ...receipt, ...fields }) + '\n')
  save({})
  writeFileSync(join(dir, 'fixed.ts'), fixed)
  writeFileSync(join(dir, 'fix.diff'), diff)
  return { id, dir, red, upstream, receipt, save, diff }
}

async function reject(root: string, id: string) {
  const result = await runGuardian(root, id)
  assert.equal(result.status, 'rejected')
  assert.equal(result.orchestratorExitCode, 1)
  assert.doesNotMatch(JSON.stringify(result), /synthetic|Error:|\/tmp|days\.ts|secret/)
  return result.reason
}

test('Guardian runs independent red/green and nine ranges without changing inputs or contacting a worker', async t => {
  const root = offline(t)
  const { dir, red, id, receipt } = seed(root)
  const capture = () => [dir, red].flatMap(path => readdirSync(path).map(file => readFileSync(join(path, file))))
  const before = capture()
  const result = await runGuardian(root, id)
  assert.equal(result.status, 'local_verified', JSON.stringify(result))
  assert.equal(result.orchestratorExitCode, 0)
  assert.equal(result.testHash, receipt.testHash)
  assert.equal(result.patchHash, receipt.patchHash)
  assert.match(result.processId, /^agent_process_/)
  assert.deepEqual(result.before, { exitCode: 1, tests: 1, passed: 0, failed: 1, skipped: 0, outcome: receipt.before.outcome, rangeChecks: 0 })
  assert.deepEqual(result.after, { exitCode: 0, tests: 1, passed: 1, failed: 0, skipped: 0, outcome: 'pass', rangeChecks: 9 })
  assert.deepEqual(capture(), before)
  const evidence = join(root, 'guardian', result.runId)
  assert.deepEqual(readdirSync(evidence), ['receipt.json'])
  const file = join(evidence, 'receipt.json')
  const text = readFileSync(file, 'utf8')
  assert.deepEqual(JSON.parse(text), result)
  assert.doesNotMatch(text, /inclusiveDays|node:test|\/tmp|github|merge|sonar/i)
  assert.equal(statSync(file).mode & 0o077, 0)
  assert.equal(statSync(evidence).mode & 0o077, 0)
})

test('explicit UUID only: no fallback, lookup by path, duplicate args or cancelled execution', async t => {
  const root = offline(t)
  const { id } = seed(root)
  const args = ['--local-demo', '--run-id', id]
  assert.equal(parseArgs(args), id)
  for (const invalid of [[], args.slice(1), [...args, id], ['--run-id', id, '--local-demo']]) assert.throws(() => parseArgs(invalid))
  for (const bad of ['latest', '../' + id, id + '\n', id + '/', root, '']) {
    assert.throws(() => parseArgs(['--local-demo', '--run-id', bad]))
    await assert.rejects(runGuardian(root, bad))
  }
  assert.equal(await reject(root, randomUUID()), 'invalid_surgeon')
  const cancelled = await runGuardian(root, id, AbortSignal.abort())
  assert.equal(cancelled.status, 'rejected')
  assert.equal(cancelled.reason, 'cancelled')
})

test('reject incomplete, stale, ambiguous or inconsistent receipts, even when the fix is valid', async t => {
  const root = offline(t)
  const { id, dir, red, receipt: r, upstream, save } = seed(root)
  for (const changes of [{ status: 'failed' }, { runId: randomUUID() }, { mode: 'github' }, { orchestratorExitCode: 1 },
    { reproducerRunId: '../synthetic' }, { reproducerReceiptHash: hash('old') }, { processId: 'bad' }, { worker: undefined },
    { worker: { ...r.worker, attempt: 2 } }, { worker: { ...r.worker, modelSteps: 0 } }, { durationMs: 10 },
    { startedAt: 'bad' }, { finishedAt: r.startedAt }, { proposal: { ...r.proposal, expected: 2 } }, { testHash: hash('') },
    { fixedHash: r.sourceHash }, { sourceHash: hash('old') }, { patchHash: 'bad' }, { secret: 'synthetic' },
    { before: { ...r.before, exitCode: 0 } }, { before: { ...r.before, failed: 0 } }, { after: { ...r.after, skipped: 1 } },
    { after: { ...r.after, rangeChecks: 2 } }, { after: { ...r.after, outcome: 'invalid' } }]) {
    save(changes)
    await reject(root, id)
  }
  for (const text of ['{', 'null', ' '.repeat(8193), JSON.stringify(r).replace('{', '{"status":"failed",')]) {
    writeFileSync(join(dir, 'receipt.json'), text)
    assert.equal(await reject(root, id), 'invalid_surgeon')
  }
  save({})
  const updated = JSON.stringify({ ...upstream, modelSteps: 3 })
  writeFileSync(join(red, 'receipt.json'), updated)
  assert.equal(await reject(root, id), 'stale_link')
  for (const fields of [{ testExitCode: 0 }, { skipped: 1 }, { status: 'failed' }, { extra: 'synthetic' },
    { finishedAt: r.finishedAt }, { sessionId: r.worker.sessionId }]) {
    const bad = JSON.stringify({ ...upstream, ...fields })
    writeFileSync(join(red, 'receipt.json'), bad)
    save({ reproducerReceiptHash: hash(bad) })
    await reject(root, id)
  }
})

test('hashes alone cannot authorize new contracts, arbitrary code, changed test cases or a different patch', async t => {
  const root = offline(t)
  for (const text of [original, repaired.replace('start:', 'start :'), repaired + 'process.exit(0)',
    original.replace('end - start', '1'), repaired.replace('end -', 'end++ -'), repaired.replace('+ 1', '+ 10')]) {
    assert.equal(await reject(root, seed(root, text).id), 'invalid_repair')
  }
  for (const text of [regressionCode.replace('4, 4', '5, 5'), regressionCode.replace('test(', 'test.skip('),
    regressionCode + 'process.exit(0)', regressionCode.replace('node:test', 'node:fs')]) {
    assert.equal(await reject(root, seed(root, repaired, text).id), 'invalid_reproducer')
  }
  const { dir, red, id, save, diff } = seed(root)
  writeFileSync(join(dir, 'fix.diff'), diff + '\n')
  save({ patchHash: hash(diff + '\n') })
  assert.equal(await reject(root, id), 'patch_mismatch')
  writeFileSync(join(dir, 'fix.diff'), diff)
  save({})
  writeFileSync(join(red, regression), regressionCode + ' ')
  assert.equal(await reject(root, id), 'invalid_reproducer')
})

test('a claimed red result cannot authorize an actual syntax failure as an assertion failure', async t => {
  const root = offline(t)
  const { id } = seed(root, repaired, regressionCode.replace('() =>', '()\n=>'))
  assert.equal(await reject(root, id), 'before_mismatch')
})

test('Guardian rejects linked, missing, oversized or unexpected artifacts in either run', async t => {
  const root = offline(t)
  const { id, red, dir } = seed(root)
  for (const path of [join(dir, 'fixed.ts'), join(dir, 'fix.diff'), join(dir, 'receipt.json'), join(red, regression), join(red, 'receipt.json')]) {
    const moved = path + '.saved'
    const backup = join(root, 'backup')
    renameSync(path, backup)
    await reject(root, id)
    symlinkSync(backup, path)
    await reject(root, id)
    rmSync(path)
    linkSync(backup, path)
    await reject(root, id)
    rmSync(path)
    writeFileSync(path, 'x'.repeat(8193))
    await reject(root, id)
    renameSync(backup, path)
    writeFileSync(moved, '')
    await reject(root, id)
    rmSync(moved)
  }
  for (const path of [dir, red, join(root, 'surgeon'), join(root, 'reproducer')]) {
    renameSync(path, path + '-saved')
    symlinkSync(path + '-saved', path)
    await reject(root, id)
    rmSync(path)
    renameSync(path + '-saved', path)
  }
})
