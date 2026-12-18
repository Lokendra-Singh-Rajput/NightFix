import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineHarness } from '@future-agi/omega-sdk'
import { Journal, load } from './evidence.ts'
import { restore } from './fixture.ts'
import { drive } from './runner.ts'
import { allocate, DemoFailure, directory, ensure, hash, read, reportFailure, runPath, runs } from './storage.ts'
import { TirionWorker } from './worker.ts'
import { stageExecutor } from './workflow.ts'

const cancel = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => cancel.abort())

// This barrier exists only for the dedicated child. It never starts the fix before the parent kills it.
async function stopAtRed(journal: Journal) {
  ensure(process.send && process.connected, 'Missing crash driver')
  process.send({ runId: journal.runId, checkpoint: journal.state.checkpoint?.id })
  await new Promise<never>((_, reject) => {
    const timeout = setTimeout(() => reject(new DemoFailure('Crash driver timed out')), 15_000)
    process.once('disconnect', () => {
      clearTimeout(timeout)
      reject(new DemoFailure('Crash driver disconnected'))
    })
  })
}

function recordRecovery(journal: Journal) {
  const s = journal.state
  const witness = join(journal.directory, 'interruption.json')
  if (existsSync(witness) && !s.events.some(e => e.type === 'process.killed')) {
    const proof = JSON.parse(read(witness, 2048))
    ensure(proof.runId === s.runId && proof.signal === 'SIGKILL' && proof.checkpoint === s.checkpoint?.id &&
      proof.digest === hash(read(join(journal.directory, 'state.json'))) && new Date(proof.timestamp).toISOString() === proof.timestamp,
    'Invalid termination record')
    journal.event('process.killed', { signal: 'SIGKILL', completed: s.completed.length }, proof.timestamp)
  }
  const gapMs = Math.max(0, Date.now() - Date.parse(s.timestamp))
  s.recoveryCount++
  journal.event('run.resumed', { gapMs, completed: s.completed.length, reusedReceipt: !!s.results[s.pending[0]] })
}

async function execute() {
  const [action, id, ...extra] = process.argv.slice(2)
  const resume = action === 'resume'
  const drill = action === '--crash-child'
  ensure(!extra.length && (resume ? !!id : !id && (!action || action === '--probe-only' || (drill && process.send))), 'Invalid demo arguments')
  const dir = resume ? runPath(runs, id) : allocate()
  if (resume) {
    const prior = load(dir)
    ensure(prior.status === 'running', 'Terminal runs cannot be resumed')
    restore(dir, prior)
  }
  const rootDir = directory(join(dir, 'omega'), !resume)
  // One live writer per logical run. Never force takeover of the harness lock.
  const harness = await defineHarness({ name: 'nightfix', rootDir, sandbox: 'local' }).start()
  try {
    const journal = resume ? Journal.reopen(dir) : Journal.create(dir, action === '--probe-only' ? 'probe' : 'demo')
    restore(dir, journal.state)
    let admitted = false
    const lead = harness.defineAgentProcess({
      name: 'nightfix-lead',
      async main(ctx) {
        const signal = AbortSignal.any([ctx.signal, cancel.signal])
        const worker = new TirionWorker(journal, signal)
        try {
          const perform = stageExecutor(ctx.workspace.rootDir, worker, journal, signal)
          await drive(journal, perform, signal, drill ? () => stopAtRed(journal) : undefined, () => {
            if (resume) recordRecovery(journal)
            admitted = true
            journal.event('omega.started', { processId: ctx.processId })
          })
          return true
        } finally {
          worker.dispose()
        }
      }
    })
    const result = await lead.start()
    if (!admitted) throw result.error ?? new DemoFailure('Workflow admission failed')
    journal.event('omega.finished', { status: result.record.status })
    if (result.error || result.record.status !== 'stopped' || !result.value) {
      process.exitCode = 1
      journal.finish(cancel.signal.aborted ? 'Cancelled' : result.error instanceof DemoFailure ? result.error.message : 'Omega workflow failed')
      return
    }
    journal.finish()
  } finally {
    await harness.stop()
  }
}

await execute().catch(reportFailure)
