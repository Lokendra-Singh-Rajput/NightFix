import assert from 'node:assert/strict'
import childProcess, { fork } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AgentWorkflowRunner, FileOmegaDurableTaskJournalStore } from '@future-agi/omega-core'
import { hash, original, regression } from '../scripts/omega-tirion/fixture.ts'
import { parseArgs, runWorkflow } from '../scripts/orchestration/index.ts'
import { reopen } from '../scripts/orchestration/state.ts'
import { restore, stages } from '../scripts/orchestration/stages.ts'
import { fixtureCase, reproduceDiagnosis } from '../scripts/reproducer/index.ts'
import { bug, code, intercept } from './orchestration-fixture.ts'

function offline(t: test.TestContext, repair?: string, onCall?: () => void) {
  const data = mkdtempSync(join(tmpdir(), 'nightfix-orchestration-'))
  mkdirSync(join(data, 'detective'))
  const input = join(data, 'detective', 'issue.json')
  writeFileSync(input, JSON.stringify(bug))
  const workers = intercept(t.mock, repair, onCall)
  t.after(() => {
    rmSync(data, { recursive: true, force: true })
    assert.equal(workers.network.mock.callCount(), 0)
  })
  return { data, input, workers, dir: (id: string) => join(data, 'orchestration', id) }
}

const text = (path: string) => readFileSync(path, 'utf8')

test('only local mode or an explicit resume UUID is admitted', () => {
  const id = randomUUID()
  assert.equal(parseArgs(['--local-demo']), undefined)
  assert.equal(parseArgs(['--resume', id]), id)
  for (const bad of [[], ['--resume'], ['--resume', '../' + id], ['--resume', 'latest'], ['--resume', id, id],
    ['--local-demo', id], ['--local-demo', '--resume', id], ['--run-id', id]]) assert.throws(() => parseArgs(bad))
})

test('five native tools, two durable dispatches, one exact test and independent Guardian verification', async t => {
  let run = ''
  const { data, input, workers, dir } = offline(t, undefined, () => {
    const state = reopen(run)
    assert.equal(state.timeline.at(-1)?.type, 'dispatch')
    assert.equal(state.timeline.at(-1)?.stage, workers.calls.at(-1))
  })
  const result = await runWorkflow(data, { started: id => { run = dir(id) } })
  assert.equal(result.status, 'local_verified', JSON.stringify(result))
  assert.equal(result.remoteSonar, 'unverified')
  assert.deepEqual(result.completed, stages)
  assert.deepEqual(workers.calls, ['reproducer', 'surgeon'])
  assert.deepEqual(result.verification?.before, { tests: 1, passed: 0, failed: 1, skipped: 0, exitCode: 1,
    outcome: 'assertion: expected 1, actual 0', rangeChecks: 0 })
  assert.deepEqual(result.verification?.after, { tests: 1, passed: 1, failed: 0, skipped: 0, exitCode: 0,
    outcome: 'pass', rangeChecks: 9 })
  for (const child of [result.evidence.reproducer, result.evidence.surgeon, result.evidence.guardian]) {
    assert.equal(child?.testHash, hash(code))
  }
  assert.equal(text(input), JSON.stringify(bug))
  assert.equal(readdirSync(join(data, 'detective')).length, 2)
  const state = JSON.parse(text(join(run, 'state.json')))
  assert.equal(state.checkpoint.phase, 'finished')
  assert.deepEqual(state.checkpoint.completedNodeIds, ['input', ...stages, 'final'])
  assert.deepEqual(JSON.parse(text(join(run, 'report.json'))), JSON.parse(JSON.stringify(result)))
  for (const name of ['state.json', 'scout.json', 'report.json', 'tools.jsonl']) {
    assert.doesNotMatch(text(join(run, name)), /private-|\$\(ignore\)|\b964217\b|node:test|\/tmp\//)
  }
  assert.equal(statSync(run).mode & 0o077, 0)
  await assert.rejects(runWorkflow(data, { resume: result.runId }))
  assert.equal(workers.calls.length, 2)

  // Even updating the outer digest must not legitimize a false Guardian verdict.
  const guardian = result.evidence.guardian!
  const path = join(data, 'guardian', guardian.runId, 'receipt.json')
  const raw = text(path)
  const valid = JSON.parse(raw)
  for (const change of [{ testHash: hash(code + ' ') }, { before: { ...valid.before, exitCode: 0 } },
    { after: { ...valid.after, rangeChecks: 3 } }, { surgeonRunId: randomUUID() }, { status: 'rejected' }]) {
    const changed = JSON.stringify({ ...valid, ...change }) + '\n'
    writeFileSync(path, changed)
    const link = { ...guardian, receiptHash: hash(changed) }
    assert.throws(() => restore(data, run, { ...result.evidence, guardian: link }))
  }
  writeFileSync(path, raw)
  const patch = join(data, 'surgeon', result.evidence.surgeon!.runId, 'fix.diff')
  writeFileSync(patch, text(patch) + '\n')
  assert.throws(() => restore(data, run, result.evidence))
})

test('kill only the idle test child at durable red; reject competing owners, then resume once', { timeout: 30_000 }, async t => {
  const { data, input, workers, dir } = offline(t)
  const child = fork(new URL('./orchestration-fixture.ts', import.meta.url), [data], { silent: true, execArgv: [] })
  const exit = once(child, 'exit')
  t.after(() => { if (child.connected) child.disconnect() })
  const [message] = await Promise.race([once(child, 'message'), exit.then(() => assert.fail('Child left before checkpoint'))])
  const { runId } = message
  assert.deepEqual(message, { runId, calls: ['reproducer'], active: 0 })
  const run = dir(runId)
  const statePath = join(run, 'state.json')
  const before = reopen(run)
  assert.deepEqual(before.completed, stages.slice(0, 3))
  assert.deepEqual(before.checkpoint?.nextNodeIds, ['surgeon'])
  assert.equal(before.checkpoint?.phase, 'after_superstep')
  assert.equal(before.evidence.reproducer?.testHash, hash(code))
  const resume = t.mock.method(AgentWorkflowRunner.prototype, 'resume')
  const attempt = () => runWorkflow(data, { resume: runId })
  await assert.rejects(attempt(), /locked/)
  assert.deepEqual(reopen(run), before)
  assert.ok(child.kill('SIGKILL'))
  assert.deepEqual(await exit, [null, 'SIGKILL'])
  rmSync(input) // a resume cannot re-read the issue or run Scout/Detective again

  const red = join(data, 'reproducer', before.evidence.reproducer!.runId)
  const detective = join(data, 'detective', `${before.evidence.detective!.runId}.json`)
  for (const path of [join(run, 'scout.json'), detective, join(red, 'receipt.json'), join(red, regression),
    join(run, 'tools.jsonl'), statePath]) {
    const bytes = text(path)
    writeFileSync(path, bytes + ' ')
    await assert.rejects(attempt())
    assert.equal(text(path), bytes + ' ')
    writeFileSync(path, bytes)
  }
  for (const corrupt of [
    (s: typeof before) => { s.versions.schema++ },
    (s: typeof before) => { s.versions.core = '0.0.0' },
    (s: typeof before) => { s.evidence.detective!.proposal.expected = 0 },
    (s: typeof before) => { s.checkpoint!.state.input = randomUUID() },
    (s: typeof before) => { s.evidence.reproducer!.testHash = hash(code + ' ') },
    (s: typeof before) => { s.timeline.push({ type: 'dispatch', stage: 'surgeon', childId: randomUUID(), at: new Date().toISOString() }) }
  ]) {
    const state = structuredClone(before)
    corrupt(state)
    writeFileSync(statePath, JSON.stringify({ ...state, checksum: hash(JSON.stringify(state)) }) + '\n')
    await assert.rejects(attempt())
  }
  writeFileSync(statePath, JSON.stringify({ ...before, checksum: hash(JSON.stringify(before)) }) + '\n')
  assert.equal(resume.mock.callCount(), 0)
  assert.deepEqual(workers.calls, [])
  const result = await runWorkflow(data, { resume: runId, async afterCheckpoint(stage) {
    if (stage === 'surgeon') await assert.rejects(attempt(), /locked/)
  } })
  assert.equal(result.status, 'local_verified', JSON.stringify(result))
  assert.equal(result.runId, runId)
  assert.equal(resume.mock.callCount(), 1)
  assert.deepEqual(workers.calls, ['surgeon'])
  assert.deepEqual(result.evidence.reproducer, before.evidence.reproducer)
  assert.deepEqual(result.timeline.filter(e => e.type === 'completed').map(e => e.stage), stages)
  assert.deepEqual(result.timeline.filter(e => e.type === 'dispatch').map(e => e.stage), ['reproducer', 'surgeon'])
  assert.equal(result.timeline.filter(e => e.type === 'resumed').length, 1)
  const after = JSON.parse(text(statePath))
  assert.notEqual(after.workflowRunId, before.workflowRunId)
  assert.equal(after.checkpoint.state.toolJournalRunId, before.checkpoint?.state.toolJournalRunId)
  for (const stage of stages.slice(1)) assert.equal(readdirSync(join(data, stage)).length, 1)
  await assert.rejects(attempt())
})

for (const gap of ['started', 'succeeded']) {
  test(`reuse a verified red receipt before its checkpoint with native journal ${gap}`, async t => {
    const { data, dir, workers } = offline(t)
    const cancel = new AbortController()
    let run = '', snapshot = '', journal = ''
    const prototype = FileOmegaDurableTaskJournalStore.prototype
    const save = prototype.save
    t.mock.method(prototype, 'save', async function (this: typeof prototype, input: Parameters<typeof save>[0]) {
      const capture = input.metadata?.workflowNodeId === 'reproducer' && input.status === 'succeeded' && !snapshot
      if (capture) {
        snapshot = text(join(run, 'state.json'))
        journal = text(join(run, 'tools.jsonl'))
      }
      const saved = await save.call(this, input)
      if (capture && gap === 'succeeded') journal = text(join(run, 'tools.jsonl'))
      return saved
    })
    const result = await runWorkflow(data, { signal: cancel.signal, started: id => { run = dir(id) },
      async afterCheckpoint(stage) { if (stage === 'reproducer') cancel.abort() } })
    assert.equal(result.status, 'cancelled')
    assert.deepEqual(workers.calls, ['reproducer'])
    // Restore only the captured synthetic generation. No child has touched the repair yet.
    assert.ok(snapshot && journal)
    rmSync(join(run, 'report.json'))
    writeFileSync(join(run, 'state.json'), snapshot)
    writeFileSync(join(run, 'tools.jsonl'), journal)
    assert.deepEqual(reopen(run).completed, stages.slice(0, 2))
    const resumed = await runWorkflow(data, { resume: result.runId })
    assert.equal(resumed.status, 'local_verified', JSON.stringify(resumed))
    assert.deepEqual(workers.calls, ['reproducer', 'surgeon'])
  })
}

test('invalid typed diagnosis cannot trigger a model call or fall back to the local issue', t => {
  const { data, workers } = offline(t)
  const signal = new AbortController().signal
  for (const diagnosis of [{ runId: 'latest', proposal: fixtureCase },
    { runId: randomUUID(), proposal: { ...fixtureCase, start: 5, end: 5 } },
    { runId: randomUUID(), proposal: { ...fixtureCase, expected: 0 } }]) {
    assert.throws(() => reproduceDiagnosis(data, diagnosis, signal, () => assert.fail('unexpected intent')))
  }
  assert.deepEqual(workers.calls, [])
  assert.deepEqual(readdirSync(data), ['detective'])
})

test('Scout rejection and Detective non-diagnosis are terminal and never dispatch', async t => {
  const { data, input, workers } = offline(t)
  for (const issue of [{ ...bug, state: 'closed' }, { ...bug, title: 'notinclusiveDays' }, null]) {
    writeFileSync(input, JSON.stringify(issue))
    const result = await runWorkflow(data)
    assert.equal(result.status, 'not-diagnosed')
    assert.deepEqual(result.completed, issue?.state === 'open' ? ['scout'] : [])
    assert.equal(result.remoteSonar, 'unverified')
    assert.ok(result.stoppedChild)
    assert.doesNotMatch(JSON.stringify(result), /private-|964217/)
    await assert.rejects(runWorkflow(data, { resume: result.runId }))
  }
  assert.deepEqual(workers.calls, [])
})

test('cancellation during dispatch is terminal, bounded and cannot start a second worker', { timeout: 5000 }, async t => {
  const cancel = new AbortController()
  let run = '', state = '', journal = ''
  const { data, dir, workers } = offline(t, undefined, () => {
    state = text(join(run, 'state.json'))
    journal = text(join(run, 'tools.jsonl'))
    cancel.abort()
  })
  const result = await runWorkflow(data, { signal: cancel.signal, started: id => { run = dir(id) } })
  assert.equal(result.status, 'cancelled')
  assert.equal(result.verification, undefined)
  assert.deepEqual(workers.calls, ['reproducer'])
  await assert.rejects(runWorkflow(data, { resume: result.runId }))
  // Restore the exact synthetic in-flight generation: native claim + durable intent but no verified receipt.
  rmSync(join(run, 'report.json'))
  writeFileSync(join(run, 'state.json'), state)
  writeFileSync(join(run, 'tools.jsonl'), journal)
  await assert.rejects(runWorkflow(data, { resume: result.runId }), /Unresolved dispatch/)
  assert.equal(text(join(run, 'state.json')), state)
  assert.deepEqual(workers.calls, ['reproducer'])
})

test('a green constant repair fails range checks and cannot reach Guardian or be retried', async t => {
  const { data, workers } = offline(t, original.replace('end - start', '1'))
  const result = await runWorkflow(data)
  assert.equal(result.status, 'failed')
  assert.deepEqual(result.completed, stages.slice(0, 3))
  assert.deepEqual(workers.calls, ['reproducer', 'surgeon'])
  assert.equal(result.verification, undefined)
  await assert.rejects(runWorkflow(data, { resume: result.runId }))
})

test('Guardian rejection overrides a successful Surgeon receipt', async t => {
  const { data, workers } = offline(t)
  // Force just the independent Guardian boundary oracle to fail in a real restricted Node process.
  const spawn = childProcess.spawnSync
  const hook = t.mock.method(childProcess, 'spawnSync', (cmd: string, args: string[], options: childProcess.SpawnSyncOptions) =>
    spawn(cmd, args.map(arg => arg.replace('inclusiveDays(-3, 2), 6', 'inclusiveDays(-3, 2), 7')), options))
  syncBuiltinESMExports()
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports() })
  const result = await runWorkflow(data)
  assert.equal(result.status, 'failed')
  assert.deepEqual(result.completed, stages.slice(0, 4))
  assert.equal(result.verification, undefined)
  assert.equal(result.remoteSonar, 'unverified')
  assert.deepEqual(workers.calls, ['reproducer', 'surgeon'])
  const rejection = JSON.parse(text(join(data, 'guardian', result.stoppedChild!.runId, 'receipt.json')))
  assert.equal(rejection.reason, 'range_mismatch')
})
