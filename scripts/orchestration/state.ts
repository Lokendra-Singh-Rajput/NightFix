import { lstatSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { basename, join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { defineWorkflow, FileOmegaDurableTaskJournalStore, toolStep, workflowGraphFingerprint,
  type AgentWorkflowCheckpoint } from '@future-agi/omega-core'
import { original } from '../omega-tirion/fixture.ts'
import { atomic, ensure, hash, read, uuid } from '../omega-tirion/storage.ts'
import { timestamp } from '../surgeon/handoff.ts'
import { restore, stages, type Evidence, type Stage, type StageStop } from './stages.ts'

export const graph = defineWorkflow({ id: 'nightfix-local-4a', name: 'NightFix local',
  steps: stages.map(stage => toolStep(stage, stage, { arguments: {} })) }).workflow

function version(name: string) {
  const path = findPackageJSON(name, import.meta.url)
  ensure(path)
  return JSON.parse(read(path)).version as string
}
const versions = { schema: 1, node: process.version, core: version('@future-agi/omega-core'),
  sdk: version('@future-agi/omega-sdk'), sourceHash: hash(original) }

type Status = 'running' | 'local_verified' | 'not-diagnosed' | 'failed' | 'review' | 'cancelled'
type Event = { at: string, type: 'started' | 'resumed' | 'dispatch' | 'verified' | 'completed' | 'finished',
  stage?: Stage, childId?: string }
export type Links = Partial<Record<Stage, { runId: string, receiptHash: string }>>
export type State = WorkflowState<Evidence>
export interface WorkflowState<E extends Links = Links> {
  versions: typeof versions
  runId: string
  status: Status
  timeline: Event[]
  evidence: E
  completed: Stage[]
  checkpoint?: AgentWorkflowCheckpoint
  workflowRunId?: string
  journalHash: string
  stoppedChild?: StageStop['child']
}

export function initial(dir: string): State {
  return { versions, runId: basename(dir), status: 'running', timeline: [], evidence: {}, completed: [], journalHash: hash('') }
}

function toolsText(dir: string) {
  const path = join(dir, 'tools.jsonl')
  return lstatSync(path, { throwIfNoEntry: false }) ? read(path) : ''
}

export function save(dir: string, s: WorkflowState, event?: Omit<Event, 'at'>) {
  if (event) s.timeline.push({ at: new Date().toISOString(), ...event })
  s.journalHash = hash(toolsText(dir))
  const checksum = hash(JSON.stringify(s))
  atomic(join(dir, 'state.json'), JSON.stringify({ ...s, checksum }) + '\n')
}

function omega(value: unknown, prefix: string) {
  return typeof value === 'string' && value.startsWith(prefix) && uuid.test(value.slice(prefix.length))
}

// Only a contiguous prefix of this exact, linear workflow can be resumed.
export function validateCheckpoint(s: WorkflowState, workflow = graph) {
  const cp = s.checkpoint
  ensure(cp && omega(cp.id, 'workflow_checkpoint_') && timestamp(cp.createdAt) &&
    omega(s.workflowRunId, 'workflow_run_') && omega(cp.state.toolJournalRunId, 'workflow_lineage_') &&
    cp.graphFingerprint === workflowGraphFingerprint(workflow) && cp.state.input === s.runId)
  const final = cp.completedNodeIds.includes('final')
  const order = ['input', ...stages, 'final']
  const completed = ['input', ...s.completed, ...(final ? ['final'] : [])]
  ensure(same(s.completed, stages.slice(0, s.completed.length)) && (!final || s.completed.length === stages.length))
  ensure(cp.superstep === completed.length - 1 && same(cp.completedNodeIds, completed) &&
    same(cp.scheduledNodeIds, completed) && same(cp.nextNodeIds, order.slice(completed.length, completed.length + 1)) &&
    same(cp.matchedEdgeIds, order.slice(1, completed.length + 1).map((id, i) => `${order[i]}-${id}`)) &&
    (cp.phase === 'after_superstep' || (cp.phase === 'finished' && final)))
  const nodes = cp.state.nodes as Record<string, { name: string, ok: boolean, content: unknown }>
  const steps = cp.state.steps as Array<{ nodeId: string, status: string, output: unknown, toolResult?: unknown }>
  ensure(same(Object.keys(nodes), completed) && same(nodes.input, s.runId) && same(steps.map(step => step.nodeId), completed))
  for (const step of steps) {
    const node = nodes[step.nodeId]
    ensure(step.status === 'succeeded' && same(step.output, node))
    if (step.nodeId === 'input') continue
    if (step.nodeId === 'final') ensure(same(node, s.evidence.guardian))
    // Omega drops the redundant toolResult from restored steps, retaining their output.
    else ensure(node.ok === true && node.name === step.nodeId && (step.toolResult === undefined || same(step.toolResult, node)) &&
      same(node.content, s.evidence[step.nodeId as Stage]))
  }
}

type JournalScope = { denied: { role: Stage, dispatchId: string } } | { taskId: string, prefix: number }

function validateTimeline(s: WorkflowState, feedback: boolean, scope?: JournalScope) {
  const expected: Omit<Event, 'at'>[] = [{ type: 'started' }]
  const count = Object.keys(s.evidence).length
  ensure(count === s.completed.length || count === s.completed.length + 1)
  for (const stage of stages.slice(0, count)) {
    const childId = s.evidence[stage]!.runId
    if (stage === 'surgeon' || (!feedback && stage === 'reproducer') || (s.versions.schema === 2 && stage === 'detective')) {
      expected.push({ type: 'dispatch', stage, childId })
    }
    expected.push({ type: 'verified', stage, childId })
    if (s.completed.includes(stage)) expected.push({ type: 'completed', stage, childId })
  }
  if (scope && 'denied' in scope) {
    const { role, dispatchId } = scope.denied
    ensure(s.status === 'running' && count === s.completed.length && stages[count] === role &&
      uuid.test(dispatchId) && !Object.values(s.evidence).some(link => link.runId === dispatchId))
    expected.push({ type: 'dispatch', stage: role, childId: dispatchId })
  }
  if (s.status === 'local_verified' || s.status === 'review') {
    ensure(s.timeline.at(-1)?.type === 'finished')
    expected.push({ type: 'finished' })
  }
  for (const { at, ...event } of s.timeline) {
    ensure(timestamp(at))
    if (event.type === 'resumed') ensure(same(event, { type: 'resumed' }))
    else ensure(same(event, expected.shift()), 'Unresolved dispatch or inconsistent timeline')
  }
  ensure(!expected.length)
}

export async function reconcile(data: string, dir: string, s: State, store: FileOmegaDurableTaskJournalStore) {
  await checkJournal(dir, s, store, graph)
  return restore(data, dir, s.evidence)
}

export async function checkJournal(dir: string, s: WorkflowState, store: FileOmegaDurableTaskJournalStore, workflow: typeof graph, scope?: JournalScope) {
  validateCheckpoint(s, workflow)
  if (scope) ensure(workflow.id === 'nightfix-diagnostic-4c' && s.versions.schema === 2)
  validateTimeline(s, workflow.id === 'nightfix-feedback-4d', scope)
  const raw = toolsText(dir)
  const records = await store.list()
  const review = s.status === 'review'
  if (review) {
    ensure(same(s.completed, stages.slice(0, 4)) && same(Object.keys(s.evidence), s.completed) &&
      s.checkpoint?.phase === 'after_superstep' && hash(raw) === s.journalHash)
  }
  const denied = scope && 'denied' in scope ? scope.denied.role : undefined
  const retry = scope && 'taskId' in scope ? scope : undefined
  const prefix = retry?.prefix ?? 0
  if (scope) ensure(hash(raw) === s.journalHash && raw.endsWith('\n'))
  ensure(records.length + prefix === Object.keys(s.evidence).length + Number(review || !!denied), 'Unverified native claim')
  for (const stage of stages.slice(prefix, prefix + records.length)) {
    const matches = records.filter(r => r.metadata?.workflowNodeId === stage)
    ensure(matches.length === 1)
    const [record] = matches
    const input = record.input
    ensure(record.taskId === (retry?.taskId ?? s.runId) && input && typeof input === 'object' && !Array.isArray(input) &&
      input.workflowId === workflow.id && input.lineage === s.checkpoint!.state.toolJournalRunId &&
      input.nodeId === stage && input.name === stage && input.superstep === stages.indexOf(stage) + 1 && input.attempt === 1)
    // Omega runs the receipt-only (readOnly) handler without appending a second outcome.
    // A completed checkpoint may therefore still have a started claim, but only across a resume.
    if (denied === stage) {
      ensure(record.status === 'failed' && record.result === undefined && record.error === 'Tool returned an error.' &&
        !record.metadata?.workflowToolNodePause)
      continue
    }
    if (review && stage === 'guardian') {
      ensure(record.status === 'failed' && record.result === undefined)
      continue
    }
    const verifiedAt = s.timeline.findIndex(e => e.stage === stage && e.type === 'verified')
    const completedAt = s.timeline.findIndex(e => e.stage === stage && e.type === 'completed')
    const replay = completedAt < 0 || s.timeline.slice(verifiedAt + 1, completedAt).some(e => e.type === 'resumed')
    ensure((record.status === 'started' && replay && record.result === undefined) ||
      (record.status === 'succeeded' && same(record.result, s.evidence[stage])))
  }
  if (hash(raw) !== s.journalHash) {
    // Omega can append exactly one success after our verified receipt but before its sync checkpoint.
    const end = raw.lastIndexOf('\n', raw.length - 2) + 1
    const tail = JSON.parse(raw.slice(end))
    const next = stages[s.completed.length]
    ensure(next && s.evidence[next] && hash(raw.slice(0, end)) === s.journalHash && tail.status === 'succeeded' &&
      same(tail, records.find(r => r.metadata?.workflowNodeId === next)) && raw.slice(end) === JSON.stringify(tail) + '\n')
  }
}

export function reopen(dir: string): State {
  const raw = read(join(dir, 'state.json'))
  const { checksum, ...state } = JSON.parse(raw)
  ensure(checksum === hash(JSON.stringify(state)) && raw === JSON.stringify({ ...state, checksum }) + '\n')
  ensure(state.runId === basename(dir) && same(state.versions, versions) && state.status === 'running' &&
    !state.stoppedChild && !lstatSync(join(dir, 'report.json'), { throwIfNoEntry: false }))
  const requiredKeys = [...Object.keys(initial(dir)), 'checkpoint', 'workflowRunId']
  ensure(Object.keys(state).length === requiredKeys.length && requiredKeys.every(key => Object.hasOwn(state, key)))
  return state as State
}
