import { mkdtempSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { defineHarness } from '@future-agi/omega-sdk'
import { runDetective } from '../detective/index.ts'
import { hash, original, regression, runRegression, snapshot, source, validateTest } from '../omega-tirion/fixture.ts'
import { allocate, atomic, DemoFailure, directory, ensure, uuid } from '../omega-tirion/storage.ts'
import { TirionWorker } from '../omega-tirion/worker.ts'

type Investigation = Awaited<ReturnType<typeof runDetective>>['investigation']
// Pin the known buggy fixture independently of the report and future edits to the sample.
export const sourceHash = 'cb5c8170fe17cd36bfe0944abdae6e194ee98679f8a735f8feed70e27d5f33a5'

export function proposedCase(investigation: Investigation) {
  if (investigation.status === 'not-diagnosed') {
    if (investigation.reason === 'missing-input') throw new DemoFailure('Missing local Detective input')
    if (investigation.reason === 'invalid-input') throw new DemoFailure('Invalid local Detective input')
  }
  ensure(investigation.status === 'likely-cause', 'Detective did not diagnose an eligible local bug')
  const { observations, proposedRegression } = investigation
  ensure(hash(original) === sourceHash && observations?.sourceHash === sourceHash && observations.file === source &&
    observations.functionName === 'inclusiveDays' && observations.contract === 'inclusive integer endpoints, start <= end',
    'Stale or unsupported Detective source')
  const { start, end, expected, actual } = proposedRegression ?? {}
  ensure(Number.isSafeInteger(start) && start >= 1 && start <= 9 && end === start && expected === 1 && actual === 0 &&
    observations.checks.some(c => c.start === start && c.end === end && c.expected === expected && c.actual === actual),
    'Unsupported or unobserved same-day case')
  return { start, end, expected, actual }
}

function task({ start, end, expected }: ReturnType<typeof proposedCase>) {
  return `Create only days.test.ts. Do not edit days.ts or run commands. The supervisor runs the test.
Use exactly these imports: default test from 'node:test', default assert from 'node:assert/strict',
and named inclusiveDays from './days.ts'. Write one test('same day', () => { ... }) containing only
assert.equal(inclusiveDays(${start}, ${end}), ${expected}). Use those exact numeric literals. No comments, other statements or files.`
}

export function assess(result: ReturnType<typeof runRegression>) {
  const { exitCode, tests, passed, failed, skipped, outcome } = result
  const counts = { testExitCode: exitCode, tests, passed, failed, skipped }
  if (tests === 1 && skipped === 0) {
    if (exitCode === 1 && passed === 0 && failed === 1 && outcome === 'assertion: expected 1, actual 0') {
      return { ...counts, outcome, status: 'reproduced' as const, orchestratorExitCode: 0 }
    }
    if (exitCode === 0 && passed === 1 && failed === 0 && outcome === 'pass') {
      return { ...counts, status: 'failed' as const, orchestratorExitCode: 1, reason: 'Regression passed unexpectedly' }
    }
  }
  return { testExitCode: exitCode, status: 'failed' as const, orchestratorExitCode: 1, reason: 'Invalid regression result' }
}

export function workspace(parent: string, files: Record<string, string>) {
  const root = mkdtempSync(join(parent, 'fixture-'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text, { flag: 'wx', mode: 0o600 })
  ensure(isDeepStrictEqual(snapshot(root), files), 'Fixture restoration failed')
  return root
}

export type Diagnosis = { runId: string, proposal: ReturnType<typeof proposedCase> }
export type DispatchIntent = (runId: string) => void
export const fixtureCase = Object.freeze({ start: 4, end: 4, expected: 1, actual: 0 })

async function reproduce(runId: string, proposal: Diagnosis['proposal'], signal: AbortSignal, intent?: DispatchIntent) {
  const harness = await defineHarness({ name: 'nightfix-reproducer', sandbox: 'local' }).start()
  try {
    let dispatched = false
    const lead = harness.defineAgentProcess({
      name: 'nightfix-lead',
      async main(ctx) {
        const abort = AbortSignal.any([ctx.signal, signal])
        const root = workspace(ctx.workspace.rootDir, { [source]: original })
        ensure(!dispatched, 'Refusing repeat dispatch')
        abort.throwIfAborted()
        dispatched = true
        intent?.(runId)
        const worker = new TirionWorker(runId, abort)
        let receipt
        try {
          receipt = await worker.run(root, task(proposal))
        } finally { worker.dispose() }
        abort.throwIfAborted()
        const files = snapshot(root)
        const test = files[regression]
        ensure(files[source] === original && test, 'Expected only a new regression test on the original source')
        validateTest(test, proposal)
        // Execute only the approved bytes, never paths controlled by the editing session.
        const clean = workspace(ctx.workspace.rootDir, files)
        const verdict = assess(runRegression(clean))
        ensure(isDeepStrictEqual(snapshot(clean), files), 'Test execution altered the fixture')
        return { test, verdict, processId: ctx.processId, sessionId: receipt.sessionId, modelSteps: receipt.modelSteps }
      }
    })
    const result = await lead.start()
    if (result.error) throw result.error
    ensure(result.record.status === 'stopped' && result.value, 'Omega Reproducer did not complete')
    return result.value
  } finally { await harness.stop() }
}

export async function runReproducer(dataDir: string, signal = new AbortController().signal) {
  const detective = await runDetective(dataDir)
  return reproduceCase(dataDir, detective.runId, () => proposedCase(detective.investigation), signal)
}

// The workflow already ran Detective. Do not reselect the private input or start another investigation.
export function reproduceDiagnosis(dataDir: string, diagnosis: Diagnosis, signal: AbortSignal, intent: DispatchIntent) {
  ensure(typeof diagnosis.runId === 'string' && uuid.test(diagnosis.runId) && hash(original) === sourceHash &&
    isDeepStrictEqual(diagnosis.proposal, fixtureCase), 'Invalid local diagnosis')
  return reproduceCase(dataDir, diagnosis.runId, () => fixtureCase, signal, intent)
}

async function reproduceCase(dataDir: string, detectiveRunId: string, getCase: () => Diagnosis['proposal'],
  signal: AbortSignal, intent?: DispatchIntent) {
  const dir = allocate(join(directory(dataDir, true), 'reproducer'))
  const run = { mode: 'local-demo', runId: basename(dir), startedAt: new Date().toISOString() }
  const metadata = { ...run, detectiveRunId, sourceHash }
  let result
  try {
    const proposal = getCase()
    const { test, verdict, processId, sessionId, modelSteps } = await reproduce(run.runId, proposal, signal, intent)
    signal.throwIfAborted()
    if (verdict.status === 'reproduced') atomic(join(dir, regression), test)
    result = { ...verdict, proposal, processId, sessionId, modelSteps, testHash: hash(test) }
  } catch (error) {
    const reason = signal.aborted ? 'Cancelled' : error instanceof DemoFailure ? error.message : 'Omega or fixture unavailable'
    result = { status: 'failed' as const, orchestratorExitCode: 1, reason }
  }
  const receipt = { ...metadata, ...result, finishedAt: new Date().toISOString() }
  atomic(join(dir, 'receipt.json'), JSON.stringify(receipt) + '\n')
  return receipt
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length !== 1 || args[0] !== '--local-demo') {
    console.error('Usage: npm run reproduce -- --local-demo')
    process.exitCode = 1
  } else {
    const cancel = new AbortController()
    for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => cancel.abort())
    try {
      const receipt = await runReproducer(fileURLToPath(new URL('../../.data', import.meta.url)), cancel.signal)
      process.exitCode = receipt.orchestratorExitCode
      if (receipt.status === 'reproduced') console.log(JSON.stringify(receipt))
      else console.error(JSON.stringify(receipt))
    } catch {
      console.error('Local demo: Detective or private storage unavailable')
      process.exitCode = 1
    }
  }
}
