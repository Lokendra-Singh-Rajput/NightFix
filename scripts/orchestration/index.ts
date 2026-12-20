import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, OmegaRuntime, tool, ToolRegistry } from '@future-agi/omega-core'
import { defineHarness } from '@future-agi/omega-sdk'
import { allocate, atomic, directory, ensure, runPath, uuid } from '../omega-tirion/storage.ts'
import { perform, restore, stages, StageStop, type Stage } from './stages.ts'
import { graph, initial, reconcile, reopen, save, validateCheckpoint, type Links, type WorkflowState } from './state.ts'

export function parseArgs(args: string[]) {
  if (args.length === 1 && args[0] === '--local-demo') return undefined
  ensure(args.length === 2 && args[0] === '--resume' && uuid.test(args[1]))
  return args[1]
}

type Options = {
  resume?: string
  signal?: AbortSignal
  started?: (runId: string) => void
  afterCheckpoint?: (stage: Stage, runId: string) => Promise<void>
}

export async function drive<E extends Links>(data: string, dir: string, s: WorkflowState<E>, store: FileOmegaDurableTaskJournalStore,
  signal: AbortSignal, afterCheckpoint: Options['afterCheckpoint'], workflow: typeof graph,
  verify: (data: string, dir: string, evidence: E) => unknown,
  executeStage: (data: string, dir: string, stage: Stage, evidence: E, signal: AbortSignal,
    intent: (childId: string) => void) => Promise<{ runId: string, receiptHash: string }>, journalId = s.runId) {
  const tools = new ToolRegistry()
  let stopped: StageStop | undefined
  let active: ReturnType<typeof executeStage> | undefined
  for (const stage of stages) {
    const saved = s.evidence[stage]
    tools.register(tool({ name: stage, description: `${workflow.name} ${stage}`, inputSchema: {},
      annotations: { readOnly: !!saved },
      async execute() {
        try {
          signal.throwIfAborted()
          ensure(stage === stages[s.completed.length])
          verify(data, dir, s.evidence)
          if (saved) return saved // verified receipt, but the native tool journal may still say started
          ensure(!s.evidence[stage])
          const updated = { ...s.evidence }
          active = executeStage(data, dir, stage, updated, signal, childId => {
            signal.throwIfAborted()
            ensure(!s.timeline.some(e => e.stage === stage && e.type === 'dispatch'))
            verify(data, dir, s.evidence)
            save(dir, s, { type: 'dispatch', stage, childId })
          })
          const result = await active
          signal.throwIfAborted()
          verify(data, dir, updated)
          s.evidence = updated
          save(dir, s, { type: 'verified', stage, childId: result.runId })
          return result
        } catch (error) {
          if (error instanceof StageStop) stopped = error
          throw new Error('Local stage stopped') // never forward filesystem, input or worker diagnostics
        }
      }
    }))
  }
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }), journal: { runId: journalId, store }, durability: 'sync',
    async onCheckpoint(cp, ctx) {
      if (cp.phase === 'failed' || cp.phase === 'waiting') return
      const stage = stages[s.completed.length]
      const completed = stage && cp.completedNodeIds.includes(stage)
      s.checkpoint = cp
      s.workflowRunId = ctx.workflowRunId
      if (completed) s.completed.push(stage)
      validateCheckpoint(s, workflow)
      save(dir, s, completed ? { type: 'completed', stage, childId: s.evidence[stage]!.runId } : undefined)
      if (completed) await afterCheckpoint?.(stage, s.runId)
    }
  })
  const input = { input: s.runId, sessionId: s.runId, signal }
  try {
    const output = s.checkpoint
      ? await runner.resume(workflow, input, { checkpoint: s.checkpoint, runId: s.workflowRunId })
      : await runner.run(workflow, input)
    if (stopped) throw stopped
    ensure(output.status === 'succeeded' && s.checkpoint?.phase === 'finished')
  } finally {
    // Omega can report an abort before the agent finishes disposing its sandbox.
    if (signal.aborted && active) await Promise.race([active.catch(() => {}), delay(5000, undefined, { ref: false })])
  }
}

export async function runWorkflow(data: string, options: Options = {}) {
  const deadline = AbortSignal.timeout(420_000)
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
  const resume = options.resume !== undefined
  const base = join(directory(data, !resume), 'orchestration')
  const dir = resume ? runPath(base, options.resume!) : allocate(base)
  const rootDir = directory(join(dir, 'omega'), !resume)
  // Acquire before reading any mutable run state. Never request takeover of a live owner.
  const owner = await defineHarness({ name: 'nightfix-local', rootDir, sandbox: 'local' }).start()
  try {
    const s = resume ? reopen(dir) : initial(dir)
    const store = new FileOmegaDurableTaskJournalStore(join(dir, 'tools.jsonl'))
    if (resume) await reconcile(data, dir, s, store)
    save(dir, s, { type: resume ? 'resumed' : 'started' })
    options.started?.(s.runId)
    let verification
    try {
      signal.throwIfAborted()
      if (s.checkpoint?.phase !== 'finished') await drive(data, dir, s, store, signal, options.afterCheckpoint, graph, restore, perform)
      signal.throwIfAborted()
      const checked = await reconcile(data, dir, s, store)
      signal.throwIfAborted()
      ensure(checked && s.checkpoint?.phase === 'finished')
      verification = checked
      s.status = 'local_verified'
    } catch (error) {
      if (signal.aborted) s.status = 'cancelled'
      else if (error instanceof StageStop) {
        s.status = error.status
        s.stoppedChild = error.child
      } else s.status = 'review'
    }
    save(dir, s, { type: 'finished' })
    const report = { runId: s.runId, mode: 'local-demo', status: s.status, remoteSonar: 'unverified',
      completed: s.completed, evidence: s.evidence, stoppedChild: s.stoppedChild, verification, timeline: s.timeline }
    atomic(join(dir, 'report.json'), JSON.stringify(report) + '\n')
    return report
  } finally { await owner.stop() }
}

if (import.meta.main) {
  const cancel = new AbortController()
  // Bound CLI shutdown even if an SDK lifecycle hook never settles. Never signal another PID.
  const deadline = setTimeout(() => cancel.abort(), 420_000)
  cancel.signal.addEventListener('abort', () => setTimeout(() => process.exit(1), 10_000).unref())
  for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => cancel.abort())
  try {
    const resume = parseArgs(process.argv.slice(2))
    const report = await runWorkflow(fileURLToPath(new URL('../../.data', import.meta.url)), {
      resume, signal: cancel.signal, started: runId => console.error('NightFix local:', runId)
    })
    console.log(JSON.stringify(report))
    if (report.status !== 'local_verified') process.exitCode = 1
  } catch {
    console.error('NightFix unavailable, locked, terminal or inconsistent; review private evidence. Use --local-demo or --resume <UUID>.')
    process.exitCode = 1
  } finally { clearTimeout(deadline) }
}
