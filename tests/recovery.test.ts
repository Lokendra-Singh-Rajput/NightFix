import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { exportRun, inspect, project } from '../scripts/omega-tirion/public.ts'
import { hash, original, patch, regression, restore } from '../scripts/omega-tirion/fixture.ts'
import { defineHarness } from '@future-agi/omega-sdk'
import { Journal, load, stages, type Stage } from '../scripts/omega-tirion/evidence.ts'
import { allocate } from '../scripts/omega-tirion/storage.ts'
import { drive } from '../scripts/omega-tirion/runner.ts'

// Exercise the native runner with local filesystem measurements, not a model or a production evidence directory.
function temporary(t: test.TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'nightfix-test-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  return allocate(base)
}

const signal = new AbortController().signal

test('native journal replays a successful tool when only its pre-checkpoint receipt survived', async t => {
  const dir = temporary(t)
  const journal = Journal.create(dir, 'probe')
  const path = join(dir, 'state.json')
  const event = journal.event.bind(journal)
  let receipt = ''
  journal.event = (...args) => {
    event(...args)
    if (args[0] === 'stage.verified') receipt = readFileSync(path, 'utf8')
  }
  await drive(journal, measure(dir), signal)
  writeFileSync(path, receipt)
  const restored = Journal.reopen(dir)
  await drive(restored, async () => assert.fail('must not execute twice'), signal)
  assert.deepEqual(load(dir).completed, ['connectivity'])
})

test('an unresolved side effect blocks re-dispatch and leaves evidence intact', async t => {
  const dir = temporary(t)
  const journal = Journal.create(dir, 'demo')
  await assert.rejects(drive(journal, async () => {
    journal.event('worker.dispatch', { attempt: 1 })
    throw new Error('interrupted operation')
  }, signal))
  const before = load(dir)
  await assert.rejects(drive(Journal.reopen(dir), measure(dir), signal), /Uncertain|Unresolved/)
  assert.deepEqual(load(dir), before)
})

test('restore pins exact test bytes and diffs, rejecting even a whitespace change', t => {
  const dir = temporary(t)
  const { state } = Journal.create(dir, 'demo')
  const testCode = `import test from 'node:test'
import assert from 'node:assert/strict'
import { inclusiveDays } from './days.ts'
test('same day', () => { assert.equal(inclusiveDays(7, 7), 1) })
`
  state.results.fixture = { sourceHash: hash(original) }
  state.results['generate-test'] = { testHash: hash(testCode) }
  writeFileSync(join(dir, 'original.ts'), original)
  writeFileSync(join(dir, regression), testCode)
  writeFileSync(join(dir, 'test.diff'), patch(regression, '', testCode))
  assert.equal(restore(dir, state)[regression], testCode)
  writeFileSync(join(dir, regression), testCode + '\n')
  assert.throws(() => restore(dir, state), /hash mismatch/)
})

test('export selects typed scalars only and rejects unsafe destinations and metric values', t => {
  const dir = temporary(t)
  const journal = Journal.create(dir, 'probe')
  const secret = 'private-test-marker'
  journal.event('worker.dispatch', { attempt: 1, transcript: secret })
  journal.finish(secret)
  const base = dirname(dir)
  const id = basename(dir)
  exportRun(base, id)
  const data = readFileSync(join(base, 'public', `${id}.json`), 'utf8')
  assert.ok(!data.includes(secret))
  assert.deepEqual(JSON.parse(data), JSON.parse(JSON.stringify(inspect(base, id))))
  assert.throws(() => exportRun(base, '../' + id))
  const s = load(dir)
  s.events[1].data.attempt = secret
  assert.throws(() => project(s), /Invalid metric/)
  s.events[1].data.attempt = 1
  s.timestamp = secret
  assert.throws(() => project(s))
})
function measure(dir: string) {
  return async (stage: Stage) => {
    const bytes = readFileSync(join(dir, 'state.json')).length
    writeFileSync(join(dir, stage), String(bytes), { flag: 'wx' }) // a repeated effect must fail
    return { bytes }
  }
}

test('Omega saves a normal run and rejects a second execution of a terminal run', async t => {
  const dir = temporary(t)
  const journal = Journal.create(dir, 'demo')
  await drive(journal, measure(dir), signal)
  journal.finish()
  const s = load(dir)
  assert.deepEqual(s.completed, stages)
  assert.equal(s.checkpoint?.phase, 'finished')
  assert.throws(() => Journal.reopen(dir), /Terminal/)
})

test('restore the native checkpoint after red without repeating earlier filesystem effects', async t => {
  const dir = temporary(t)
  const journal = Journal.create(dir, 'demo')
  await assert.rejects(drive(journal, measure(dir), signal, async () => { throw new Error('stop at boundary') }))
  writeFileSync(join(dir, 'state.json.interrupted.tmp'), '{')
  const before = load(dir)
  assert.deepEqual(before.pending, ['fix', 'green'])
  assert.deepEqual(before.checkpoint?.nextNodeIds, ['fix'])
  await drive(Journal.reopen(dir), measure(dir), signal)
  const after = load(dir)
  assert.notEqual(before.workflowRunId, after.workflowRunId)
  assert.deepEqual(after.completed, stages)
  assert.deepEqual(after.events.filter(e => e.type === 'stage.started').map(e => e.stage), stages)
})

test('corrupted checkpoint rejected without silently restarting', t => {
  const dir = temporary(t)
  Journal.create(dir, 'demo')
  const path = join(dir, 'state.json')
  writeFileSync(path, readFileSync(path, 'utf8').replace('running', 'passed'))
  assert.throws(() => load(dir), /checksum/)
  writeFileSync(path, '{')
  assert.throws(() => load(dir), SyntaxError)
})

test('the Omega harness prevents concurrent ownership of the same run', async t => {
  const rootDir = temporary(t)
  const open = () => defineHarness({ name: 'lock-test', rootDir, sandbox: 'local' }).start()
  const first = await open()
  try {
    await assert.rejects(open(), /lock|busy|owner/i)
  } finally { await first.stop() }
})
