import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { defineHarness } from '@future-agi/omega-sdk'
import { investigate } from '../detective/investigate.ts'
import { hash, original, patch, regression, runRegression, snapshot, source, validateFix, verifyRange } from '../omega-tirion/fixture.ts'
import { allocate, atomic, DemoFailure, directory, ensure, uuid } from '../omega-tirion/storage.ts'
import { TirionWorker } from '../omega-tirion/worker.ts'
import { assess, workspace, type DispatchIntent } from '../reproducer/index.ts'
import { loadHandoff, omegaId } from './handoff.ts'

type Handoff = ReturnType<typeof loadHandoff>

export function parseArgs(args: string[]) {
  ensure(args.length === 3 && args[0] === '--local-demo' && args[1] === '--run-id' && uuid.test(args[2]),
    'Usage: npm run surgeon -- --local-demo --run-id <Reproducer UUID>')
  return args[2]
}

function task({ start, end, expected, actual }: Handoff['proposal']) {
  return `Repair inclusiveDays in days.ts. Count both endpoints for all integers start <= end.
For (${start}, ${end}) the expected result is ${expected}, not ${actual}.
Make the smallest change to the return expression only. Use only start, end, 0, 1, +, -, parentheses and spaces.
Preserve all other bytes. Do not edit days.test.ts, add comments or files, or run commands. The supervisor runs tests.`
}

function validateRepair(fixed: string) {
  validateFix(fixed)
  // The shared lexical filter alone does not rule out e.g. end-- or adjacent operands.
  const [prefix, suffix] = original.split('end - start')
  const expression = fixed.slice(prefix.length, -suffix.length)
  ensure(fixed === prefix + expression + suffix && !/[\r\n;]|\d\d/.test(expression) &&
    'observations' in investigate('inclusiveDays', fixed), 'Expected only a simple return expression change')
}

function verify(parent: string, implementation: string, test: string, phase: 'before' | 'after') {
  const start = performance.now()
  const files = { [source]: implementation, [regression]: test }
  const root = workspace(parent, files)
  const result = runRegression(root)
  if (phase === 'before') {
    ensure(assess(result).status === 'reproduced', 'Could not reproduce the expected assertion failure')
  } else {
    ensure(result.outcome === 'pass' && result.exitCode === 0 && result.tests === 1 && result.passed === 1 &&
      result.failed === 0 && result.skipped === 0, 'Regression did not pass')
    verifyRange(root)
  }
  ensure(isDeepStrictEqual(snapshot(root), files), 'Verification changed the fixture')
  return { ...result, rangeChecks: phase === 'after' ? 3 : 0, durationMs: Math.round(performance.now() - start) }
}

async function repair(runId: string, { test, proposal }: Handoff, signal: AbortSignal, intent?: DispatchIntent) {
  const harness = await defineHarness({ name: 'nightfix-surgeon', sandbox: 'local' }).start()
  try {
    let dispatched = false
    const lead = harness.defineAgentProcess({
      name: 'nightfix-lead',
      async main(ctx) {
        const abort = AbortSignal.any([ctx.signal, signal])
        abort.throwIfAborted()
        const parent = ctx.workspace.rootDir
        const before = verify(parent, original, test, 'before')
        const scratch = workspace(parent, { [source]: original, [regression]: test })
        ensure(!dispatched, 'Refusing repeat dispatch')
        abort.throwIfAborted()
        dispatched = true
        intent?.(runId)
        // No journal, retry callback or connectivity probe.
        const worker = new TirionWorker(runId, abort)
        let details
        try { details = await worker.run(scratch, task(proposal)) } finally { worker.dispose() }
        abort.throwIfAborted()
        const { sessionId, status, exitCode, modelSteps, attempt, durationMs } = details
        ensure(omegaId(ctx.processId, 'agent_process_') && omegaId(sessionId, 'subagent_session_') &&
          status === 'succeeded' && exitCode === 0 && attempt === 1 && Number.isSafeInteger(modelSteps) && modelSteps > 0 &&
          Number.isSafeInteger(durationMs) && durationMs >= 0, 'Invalid worker result')
        const files = snapshot(scratch)
        const fixed = files[source]
        ensure(fixed && files[regression] === test, 'Missing source or changed regression')
        validateRepair(fixed)
        // Never execute in scratch or take a new test from the worker.
        const after = verify(parent, fixed, test, 'after')
        abort.throwIfAborted()
        return { fixed, before, after, processId: ctx.processId,
          worker: { sessionId, status, exitCode, modelSteps, attempt, durationMs } }
      }
    })
    const result = await lead.start()
    if (result.error) throw result.error
    ensure(result.record.status === 'stopped' && result.value, 'Omega Surgeon did not complete')
    return result.value
  } finally { await harness.stop() }
}

export async function runSurgeon(dataDir: string, reproducerRunId: string, signal = new AbortController().signal,
  intent?: DispatchIntent) {
  ensure(typeof reproducerRunId === 'string' && uuid.test(reproducerRunId), 'Expected an explicit Reproducer UUID')
  const dir = allocate(join(directory(dataDir), 'surgeon'))
  const start = Date.now()
  const run = { mode: 'local-demo', runId: basename(dir), reproducerRunId, startedAt: new Date(start).toISOString() }
  let result
  try {
    signal.throwIfAborted()
    const input = loadHandoff(dataDir, reproducerRunId)
    const { fixed, before, after, processId, worker } = await repair(run.runId, input, signal, intent)
    signal.throwIfAborted()
    ensure(isDeepStrictEqual(loadHandoff(dataDir, reproducerRunId), input), 'Reproducer evidence changed during repair')
    const diff = patch(source, original, fixed)
    atomic(join(dir, 'fixed.ts'), fixed)
    atomic(join(dir, 'fix.diff'), diff)
    result = { status: 'fixed' as const, orchestratorExitCode: 0, processId, worker, before, after,
      reproducerReceiptHash: input.receiptHash, proposal: input.proposal, testHash: input.testHash,
      sourceHash: hash(original), fixedHash: hash(fixed), patchHash: hash(diff) }
  } catch (error) {
    const reason = signal.aborted ? 'Cancelled' : error instanceof DemoFailure ? error.message : 'Handoff, Omega or fixture unavailable'
    result = { status: 'failed' as const, orchestratorExitCode: 1, reason }
  }
  const finish = Date.now()
  const receipt = { ...run, ...result, finishedAt: new Date(finish).toISOString(), durationMs: finish - start }
  atomic(join(dir, 'receipt.json'), JSON.stringify(receipt) + '\n')
  return receipt
}

if (import.meta.main) {
  try {
    const runId = parseArgs(process.argv.slice(2))
    const cancel = new AbortController()
    for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => cancel.abort())
    const receipt = await runSurgeon(fileURLToPath(new URL('../../.data', import.meta.url)), runId, cancel.signal)
    process.exitCode = receipt.orchestratorExitCode
    if (receipt.status === 'fixed') console.log(JSON.stringify(receipt))
    else console.error(JSON.stringify(receipt))
  } catch (error) {
    console.error(error instanceof DemoFailure ? error.message : 'Local demo: private storage unavailable')
    process.exitCode = 1
  }
}
