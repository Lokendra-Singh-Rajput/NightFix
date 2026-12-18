import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { AgentWorkflowCheckpoint } from '@future-agi/omega-core'
import { atomic, DemoFailure, ensure, hash, read, uuid } from './storage.ts'

export { DemoFailure }
export const stages = ['connectivity', 'fixture', 'generate-test', 'red', 'fix', 'green'] as const
export type Stage = typeof stages[number]
export type Fields = Record<string, string | number | boolean | null>
export type Mode = 'probe' | 'demo'
export const plan = (mode: Mode) => mode === 'probe' ? stages.slice(0, 1) : [...stages]

export interface RunEvent {
  sequence: number
  timestamp: string
  type: string
  stage?: Stage
  data: Fields
}

export interface State {
  version: 2
  runId: string
  mode: Mode
  startedAt: string
  timestamp: string
  durationMs: number
  retryCount: number
  recoveryCount: number
  status: 'running' | 'passed' | 'failed'
  completed: Stage[]
  pending: Stage[]
  results: Partial<Record<Stage, Fields>>
  events: RunEvent[]
  checkpoint?: AgentWorkflowCheckpoint
  workflowRunId?: string
}

export function load(dir: string, file: 'state.json' | 'before.json' = 'state.json'): State {
  const { checksum, ...state } = JSON.parse(read(join(dir, file)))
  ensure(hash(JSON.stringify(state)) === checksum, 'Checkpoint checksum mismatch')
  validateState(state as State, basename(dir))
  return state as State
}

export function validateState(s: State, id: string) {
  ensure(s.version === 2 && s.runId === id && uuid.test(id) && ['probe', 'demo'].includes(s.mode))
  ensure(['running', 'passed', 'failed'].includes(s.status))
  ensure(isDeepStrictEqual([...s.completed, ...s.pending], plan(s.mode)))
  ensure(s.events.length && s.events.every((e, i) => e.sequence === i + 1 && Number.isFinite(Date.parse(e.timestamp))))
  ensure(s.startedAt === s.events[0].timestamp && s.timestamp === s.events.at(-1)?.timestamp)
  ensure(s.retryCount === s.events.filter(e => e.type === 'worker.retry').length)
  ensure(s.recoveryCount === s.events.filter(e => e.type === 'run.resumed').length)
  const verified = s.events.filter(e => e.type === 'stage.completed')
  ensure(isDeepStrictEqual(verified.map(e => e.stage), s.completed))
  for (const e of verified) ensure(e.stage && isDeepStrictEqual(e.data, s.results[e.stage]))
  const receipts = Object.keys(s.results)
  const saved = s.events.filter(e => e.type === 'stage.verified')
  ensure(isDeepStrictEqual(saved.map(e => e.stage), receipts))
  for (const e of saved) ensure(e.stage && isDeepStrictEqual(e.data, s.results[e.stage]))
  ensure(s.durationMs === Math.max(0, Date.parse(s.timestamp) - Date.parse(s.startedAt)))
  if (s.status !== 'running') ensure(s.events.at(-1)?.type === 'run.' + s.status)
  ensure(isDeepStrictEqual(receipts, plan(s.mode).slice(0, receipts.length)))
  ensure(receipts.length >= s.completed.length && receipts.length <= s.completed.length + 1)
  const cp = s.checkpoint
  if (!cp) {
    ensure(!receipts.length && s.status !== 'passed')
    return
  }
  ensure(cp.graphFingerprint && /^[0-9a-f]{64}$/.test(cp.graphFingerprint) && cp.state.input === id)
  ensure(typeof cp.state.toolJournalRunId === 'string' && typeof s.workflowRunId === 'string')
  const final = cp.completedNodeIds.includes('final')
  ensure(!final || !s.pending.length)
  ensure(isDeepStrictEqual(cp.completedNodeIds, ['input', ...s.completed, ...(final ? ['final'] : [])]))
  ensure(cp.phase === 'after_superstep' || (cp.phase === 'finished' && final))
  ensure(isDeepStrictEqual(cp.nextNodeIds, final ? [] : [s.pending[0] ?? 'final']))
  ensure(s.status !== 'passed' || cp.phase === 'finished')
  const nodes = cp.state.nodes as Record<string, { ok: boolean, content: unknown }>
  for (const stage of s.completed) ensure(nodes[stage]?.ok && isDeepStrictEqual(nodes[stage].content, s.results[stage]))
}

export class Journal {
  readonly directory: string
  readonly state: State
  private constructor(dir: string, state: State) {
    this.directory = dir
    this.state = state
  }

  static create(dir: string, mode: Mode) {
    const now = new Date().toISOString()
    const journal = new Journal(dir, { version: 2, runId: basename(dir), mode, startedAt: now,
      timestamp: now, durationMs: 0, retryCount: 0, recoveryCount: 0, status: 'running',
      completed: [], pending: plan(mode), results: {}, events: [] })
    journal.event('run.started', { node: process.version }, now)
    return journal
  }

  static reopen(dir: string) {
    const state = load(dir)
    ensure(state.status === 'running', 'Terminal runs cannot be resumed')
    return new Journal(dir, state)
  }

  get runId() { return this.state.runId }

  event(type: string, data: Fields = {}, timestamp = new Date().toISOString(), stage = this.state.pending[0]) {
    const s = this.state
    s.timestamp = timestamp
    s.durationMs = Math.max(0, Date.parse(timestamp) - Date.parse(s.startedAt))
    s.events.push({ sequence: s.events.length + 1, timestamp, type, stage, data })
    // The checkpoint contains its own log. JSONL is a projection, never a second source of truth.
    const checksum = hash(JSON.stringify(s))
    atomic(join(this.directory, 'state.json'), JSON.stringify({ ...s, checksum }) + '\n')
    atomic(join(this.directory, 'events.jsonl'), s.events.map(e => JSON.stringify({ runId: s.runId, ...e })).join('\n') + '\n')
    if (!process.env.NODE_TEST_CONTEXT) console.log(s.runId, stage ?? '-', type, data)
  }

  retry() {
    this.state.retryCount++
    this.event('worker.retry')
  }

  finish(error?: string) {
    this.state.status = error ? 'failed' : 'passed'
    this.event('run.' + this.state.status, error ? { error } : {})
  }
}
