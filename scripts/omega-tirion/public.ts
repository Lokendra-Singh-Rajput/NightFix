import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { load, stages, type Fields, type Stage, type State } from './evidence.ts'
import { restore } from './fixture.ts'
import { atomic, directory, ensure, hash, read, runPath, uuid } from './storage.ts'

function number(value: unknown) {
  ensure(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0, 'Invalid metric')
  return value
}

function time(value: unknown) {
  ensure(typeof value === 'string' && new Date(value).toISOString() === value, 'Invalid timestamp')
  return value
}

function digest(value: unknown) {
  ensure(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'Invalid file hash')
  return value
}

function receipt(stage: Stage, result: Fields) {
  const data: Fields = { durationMs: number(result.durationMs) }
  if (stage !== 'connectivity' && stage !== 'generate-test') data.sourceHash = digest(result.sourceHash)
  if (stage !== 'connectivity' && stage !== 'fixture') data.testHash = digest(result.testHash)
  if (stage === 'red' || stage === 'green') {
    for (const key of ['exitCode', 'tests', 'passed', 'failed', 'skipped', 'rangeChecks']) data[key] = number(result[key])
    ensure(result.outcome === (stage === 'red' ? 'assertion: expected 1, actual 0' : 'pass'))
    data.outcome = result.outcome
  } else if (stage !== 'fixture') {
    ensure(result.status === 'succeeded' && result.exitCode === 0 && number(result.modelSteps) > 0)
    data.exitCode = 0
    data.attempt = number(result.attempt)
    data.modelSteps = result.modelSteps
  }
  return data
}

// Build a new projection from typed scalars. Never spread untrusted data, even for legacy runs.
export function summary(state: Pick<State, 'runId' | 'mode' | 'status' | 'startedAt' | 'timestamp' | 'durationMs' | 'retryCount' | 'completed'>) {
  ensure(typeof state.runId === 'string' && uuid.test(state.runId) && ['probe', 'demo'].includes(state.mode))
  ensure(['passed', 'failed', 'running'].includes(state.status) && Array.isArray(state.completed))
  ensure(isDeepStrictEqual(state.completed, stages.slice(0, state.completed.length)))
  return { runId: state.runId, mode: state.mode, status: state.status, startedAt: time(state.startedAt),
    timestamp: time(state.timestamp), durationMs: number(state.durationMs), retryCount: number(state.retryCount),
    completed: [...state.completed] }
}

export function project(state: State) {
  const overview = summary(state)
  ensure(isDeepStrictEqual(state.pending, (state.mode === 'demo' ? stages : stages.slice(0, 1)).slice(overview.completed.length)))
  const results = Object.fromEntries(overview.completed.map(stage => [stage, receipt(stage, state.results[stage]!)]))
  const timeline = state.events.flatMap(event => {
    const { type, stage, data } = event
    if (!['stage.started', 'stage.completed', 'worker.dispatch', 'worker.retry', 'workflow.started',
      'process.killed', 'run.resumed', 'run.started', 'run.passed', 'run.failed'].includes(type)) return []
    ensure(stage === undefined || stages.includes(stage))
    const details: Fields = {}
    if (type === 'workflow.started') {
      const id = data.workflowRunId
      ensure(typeof id === 'string' && id.startsWith('workflow_run_') && uuid.test(id.slice('workflow_run_'.length)))
      details.workflowRunId = id
    }
    if (type === 'process.killed') {
      ensure(data.signal === 'SIGKILL')
      details.signal = 'SIGKILL'
      details.completed = number(data.completed)
    }
    if (type === 'run.resumed') {
      details.completed = number(data.completed)
      details.gapMs = number(data.gapMs)
      ensure(typeof data.reusedReceipt === 'boolean')
      details.reusedReceipt = data.reusedReceipt
    }
    if (type === 'worker.dispatch') details.attempt = number(data.attempt)
    return [{ sequence: number(event.sequence), timestamp: time(event.timestamp), type, stage, ...details }]
  })
  return { version: 2, ...overview, pending: [...state.pending], recoveryCount: number(state.recoveryCount), results, timeline }
}

export function inspect(base: string, id: string) {
  const dir = runPath(base, id)
  const raw = JSON.parse(read(join(dir, 'state.json')))
  if (raw.version === undefined) {
    ensure(raw.runId === id && !('checksum' in raw) && !('checkpoint' in raw))
    return { version: 1, ...summary(raw) }
  }
  const state = load(dir)
  restore(dir, state)
  const killed = state.events.find(event => event.type === 'process.killed')
  if (killed) {
    const before = load(dir, 'before.json')
    const proof = JSON.parse(read(join(dir, 'interruption.json'), 2048))
    ensure(proof.signal === 'SIGKILL' && proof.runId === id && proof.timestamp === killed.timestamp &&
      proof.checkpoint === before.checkpoint?.id && proof.digest === hash(read(join(dir, 'before.json'))) &&
      before.pending[0] === 'fix' && before.results.red?.exitCode === 1 && killed.sequence === before.events.length + 1 &&
      isDeepStrictEqual(before.events, state.events.slice(0, before.events.length)), 'Inconsistent crash evidence')
  }
  return project(state)
}

export function exportRun(base: string, id: string) {
  const evidence = inspect(base, id)
  ensure(evidence.version === 2 && evidence.status !== 'running', 'Export requires a terminal Phase 2 run')
  const destination = directory(join(base, 'public'), true)
  atomic(join(destination, `${id}.json`), JSON.stringify(evidence, null, 2) + '\n')
}
