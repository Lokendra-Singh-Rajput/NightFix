import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { original, regression, runRegression, snapshot, source, verifyGuardianBoundaries, verifyRange } from '../omega-tirion/fixture.ts'
import { allocate, atomic, directory, ensure, uuid } from '../omega-tirion/storage.ts'
import { assess, workspace } from '../reproducer/index.ts'
import { omegaId } from '../surgeon/handoff.ts'
import { guardianProcess } from './agent.ts'
import { checked, inspectEvidence, Rejection, requireCheck } from './evidence.ts'

const usage = 'Usage: npm run guardian -- --local-demo --run-id <Surgeon UUID>'

export function parseArgs(args: string[]) {
  ensure(args.length === 3 && args[0] === '--local-demo' && args[1] === '--run-id' && uuid.test(args[2]), usage)
  return args[2]
}

function replay(parent: string, implementation: string, test: string, phase: 'before' | 'after') {
  const files = { [source]: implementation, [regression]: test }
  const root = checked('fixture_changed', () => workspace(parent, files))
  const result = checked(phase === 'before' ? 'before_mismatch' : 'after_mismatch', () => runRegression(root))
  if (phase === 'before') {
    requireCheck(assess(result).status === 'reproduced', 'before_mismatch')
  } else {
    requireCheck(result.outcome === 'pass' && result.exitCode === 0 && result.tests === 1 && result.passed === 1 &&
      result.failed === 0 && result.skipped === 0, 'after_mismatch')
    checked('range_mismatch', () => {
      verifyRange(root)
      verifyGuardianBoundaries(root)
    })
  }
  requireCheck(checked('fixture_changed', () => isDeepStrictEqual(snapshot(root), files)), 'fixture_changed')
  return { ...result, rangeChecks: phase === 'after' ? 9 : 0 }
}

export async function runGuardian(dataDir: string, surgeonRunId: string, signal = new AbortController().signal) {
  ensure(typeof surgeonRunId === 'string' && uuid.test(surgeonRunId), usage)
  const dir = allocate(join(directory(dataDir), 'guardian'))
  const started = Date.now()
  const run = { mode: 'local-demo', runId: basename(dir), surgeonRunId, startedAt: new Date(started).toISOString() }
  let result
  try {
    signal.throwIfAborted()
    const input = inspectEvidence(dataDir, surgeonRunId)
    const verified = await guardianProcess(async (root, processId, agentSignal) => {
      requireCheck(omegaId(processId, 'agent_process_'), 'omega_unavailable')
      const abort = AbortSignal.any([signal, agentSignal])
      abort.throwIfAborted()
      const before = replay(root, original, input.test, 'before')
      abort.throwIfAborted()
      const after = replay(root, input.fixed, input.test, 'after')
      abort.throwIfAborted()
      return { processId, before, after }
    })
    signal.throwIfAborted()
    const current = checked('evidence_changed', () => inspectEvidence(dataDir, surgeonRunId))
    requireCheck(isDeepStrictEqual(current, input), 'evidence_changed')
    result = { status: 'local_verified' as const, orchestratorExitCode: 0, ...input.identity, ...verified }
  } catch (error) {
    const reason = signal.aborted ? 'cancelled' : error instanceof Rejection ? error.reason : 'omega_unavailable'
    result = { status: 'rejected' as const, orchestratorExitCode: 1, reason }
  }
  const finished = Date.now()
  const receipt = { ...run, ...result, finishedAt: new Date(finished).toISOString(), durationMs: finished - started }
  atomic(join(dir, 'receipt.json'), JSON.stringify(receipt) + '\n')
  return receipt
}

if (import.meta.main) {
  try {
    const id = parseArgs(process.argv.slice(2))
    const cancel = new AbortController()
    for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => cancel.abort())
    const result = await runGuardian(fileURLToPath(new URL('../../.data', import.meta.url)), id, cancel.signal)
    process.exitCode = result.orchestratorExitCode
    console.log(JSON.stringify(result))
  } catch {
    console.error('Invalid arguments or private storage unavailable. ' + usage)
    process.exitCode = 1
  }
}
