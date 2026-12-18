import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { AgentWorkflowRunner, defineWorkflow, FileOmegaDurableTaskJournalStore, OmegaRuntime, tool, toolStep, ToolRegistry } from '@future-agi/omega-core'
import { plan, type Fields, type Journal, type Stage, type State } from './evidence.ts'
import { DemoFailure, ensure, read } from './storage.ts'

// Reconcile both sides of the gap between the external operation and Omega's next checkpoint.
// A claimed operation without a verified receipt must not be dispatched again.
async function reconcile(store: FileOmegaDurableTaskJournalStore, state: State) {
  const records = await store.list()
  const next = state.pending[0]
  const lineage = state.checkpoint?.state.toolJournalRunId
  for (const stage of plan(state.mode)) {
    const entries = records.filter(r => r.metadata?.workflowNodeId === stage)
    const receipt = state.results[stage]
    ensure(entries.length <= 1, 'Duplicate journal claim')
    const entry = entries[0]
    if (entry) {
      const input = entry.input
      ensure(entry.taskId === state.runId && input && typeof input === 'object' && !Array.isArray(input) &&
        input.lineage === lineage && input.nodeId === stage, 'Journal lineage mismatch')
      ensure(receipt, 'Uncertain operation: refusing to repeat an unverified call')
      ensure(entry.status === 'started' || (entry.status === 'succeeded' && isDeepStrictEqual(entry.result, receipt)),
        'Conflicting native journal result')
    } else ensure(!receipt, 'Missing native tool record')
  }
  if (next && !state.results[next]) {
    ensure(!state.events.some(e => e.stage === next && e.type === 'worker.dispatch'), 'Unresolved worker dispatch')
  }
}

type Operation = (stage: Stage) => Promise<Fields>
export async function drive(journal: Journal, execute: Operation, signal: AbortSignal, afterRed?: () => Promise<void>, admitted?: () => void) {
  const s = journal.state
  const checkpoint = s.checkpoint
  const path = join(journal.directory, 'tools.jsonl')
  if (existsSync(path)) read(path) // Reject links and oversized journals before Omega opens them.
  const store = new FileOmegaDurableTaskJournalStore(path)
  await reconcile(store, s)
  if (checkpoint?.phase === 'finished') {
    admitted?.()
    return
  }
  const tools = new ToolRegistry()
  let failure: unknown
  const steps = plan(s.mode).map(stage => {
    const receipt = s.results[stage]
    const name = stage.replace('-', '_')
    tools.register(tool({
      name, description: `NightFix ${stage}`, inputSchema: {},
      // A receipt-only handler cannot launch a worker, even when the journal still says started.
      annotations: { readOnly: !!receipt },
      execute: async () => {
        try {
          ensure(stage === s.pending[0], 'Unexpected workflow stage')
          if (receipt) return receipt
          ensure(!s.results[stage], 'Duplicate stage execution')
          signal.throwIfAborted()
          journal.event('stage.started')
          const start = performance.now()
          const result = { ...await execute(stage), durationMs: Math.round(performance.now() - start) }
          s.results[stage] = result
          journal.event('stage.verified', result)
          return result
        } catch (error) {
          failure = error
          throw new DemoFailure('Stage execution failed')
        }
      }
    }))
    return toolStep(stage, name, { arguments: {} })
  })
  const graph = defineWorkflow({ id: 'nightfix-v2', name: 'NightFix', steps }).workflow
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }), journal: { runId: s.runId, store }, durability: 'sync',
    onEvent(event) {
      if (event.kind === 'workflow.started') {
        admitted?.()
        journal.event('workflow.started', { workflowRunId: event.workflowRunId })
      }
    },
    async onCheckpoint(cp, ctx) {
      // Keep the last safe boundary if the tool or persistence layer failed.
      if (cp.phase === 'failed' || cp.phase === 'waiting') return
      s.checkpoint = cp
      s.workflowRunId = ctx.workflowRunId
      const stage = s.pending[0]
      if (stage && cp.completedNodeIds.includes(stage)) {
        const result = s.results[stage]
        ensure(result, 'Missing stage receipt')
        s.completed.push(stage)
        s.pending.shift()
        journal.event('stage.completed', result, undefined, stage)
        if (stage === 'red' && afterRed) await afterRed()
      } else journal.event('workflow.checkpoint', { phase: cp.phase, superstep: cp.superstep })
    }
  })
  const input = { input: s.runId, sessionId: s.runId, signal }
  const output = checkpoint
    ? await runner.resume(graph, input, { checkpoint, runId: s.workflowRunId })
    : await runner.run(graph, input)
  if (failure) throw failure
  ensure(output.status === 'succeeded' && !s.pending.length && s.checkpoint?.phase === 'finished', 'Omega workflow did not complete')
}
