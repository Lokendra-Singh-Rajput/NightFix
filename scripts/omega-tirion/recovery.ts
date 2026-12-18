import { fork } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { load, stages } from './evidence.ts'
import { restore } from './fixture.ts'
import { ensure, hash, read, reportFailure, runPath, runs, saveArtifact } from './storage.ts'

const demo = new URL('./demo.ts', import.meta.url)

async function drill() {
  const child = fork(demo, ['--crash-child'], { execArgv: [] })
  const exited = once(child, 'exit')
  const [message] = await Promise.race([once(child, 'message'), exited])
  ensure(message?.runId, 'Child stopped before reaching the verified red checkpoint')
  const dir = runPath(runs, message.runId)
  const before = load(dir)
  restore(dir, before)
  ensure(before.checkpoint?.id === message.checkpoint && before.results.red?.exitCode === 1 &&
    before.checkpoint?.nextNodeIds[0] === 'fix' && before.events.at(-1)?.type === 'stage.completed' &&
    isDeepStrictEqual(before.completed, stages.slice(0, 4)) && !before.results.fix, 'Unsafe interruption point')
  const snapshot = read(join(dir, 'state.json'))
  // Only this child handle, never a user-provided PID, process group or shell command.
  ensure(child.kill('SIGKILL'), 'Could not interrupt dedicated child')
  const [code, signal] = await exited
  ensure(code === null && signal === 'SIGKILL', 'Termination by SIGKILL not confirmed')
  const timestamp = new Date().toISOString()
  ensure(read(join(dir, 'state.json')) === snapshot, 'State advanced during interruption')
  saveArtifact(join(dir, 'before.json'), snapshot)
  saveArtifact(join(dir, 'interruption.json'), JSON.stringify({ runId: before.runId, signal, timestamp,
    checkpoint: message.checkpoint, digest: hash(snapshot) }) + '\n')
  console.log(before.runId, signal, timestamp, 'confirmed; restarting from fix')
  const resumed = fork(demo, ['resume', before.runId], { execArgv: [] })
  const [exit] = await once(resumed, 'exit')
  ensure(exit === 0, 'Resume failed; inspect the run before taking further action')
  const after = load(dir)
  restore(dir, after)
  const starts = after.events.filter(e => e.type === 'stage.started').map(e => e.stage)
  const attempts = after.events.filter(e => e.type === 'workflow.started')
  ensure(after.status === 'passed' && after.recoveryCount === 1 && attempts.length === 2 &&
    before.workflowRunId !== after.workflowRunId && isDeepStrictEqual(starts, stages) &&
    isDeepStrictEqual(before.events, after.events.slice(0, before.events.length)) &&
    after.results.green?.testHash === before.results.red.testHash, 'Recovery proof failed')
  for (const stage of before.completed) {
    ensure(isDeepStrictEqual(before.results[stage], after.results[stage]), 'A completed receipt changed')
  }
  console.log(after.runId, 'verified: six unique stages, identical test, two Omega attempts, one SIGKILL', after.durationMs, 'ms')
}

await drill().catch(reportFailure)
