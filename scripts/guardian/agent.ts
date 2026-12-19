import { defineHarness } from '@future-agi/omega-sdk'

// No model, durable root, worker or tools. The process owns only a disposable local workspace.
export async function guardianProcess<T>(verify: (root: string, processId: string, signal: AbortSignal) => Promise<T>) {
  const harness = await defineHarness({ name: 'nightfix-guardian', sandbox: 'local' }).start()
  try {
    const guardian = harness.defineAgentProcess({
      name: 'guardian',
      main: ctx => verify(ctx.workspace.rootDir, ctx.processId, ctx.signal)
    })
    const result = await guardian.start()
    if (result.error) throw result.error
    if (result.record.status !== 'stopped' || !result.value) throw new Error('Guardian did not complete')
    return result.value
  } finally { await harness.stop() }
}
