import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineHarness } from '@future-agi/omega-sdk'
import { atomic, directory } from '../omega-tirion/storage.ts'
import { maxPages, newCounts, perPage, repository, scan, ScoutFailure, type Scope } from './github.ts'

export function parseArgs(args: string[]): Scope {
  if (!args.length) return 'open'
  if (args.length === 1 && args[0] === '--include-closed') return 'all'
  throw new ScoutFailure('Usage: npm run scout [-- --include-closed]')
}

async function runProcess(scope: Scope, counts: ReturnType<typeof newCounts>, transport: typeof fetch) {
  // No durable Omega root: only the allowlisted NightFix summary is persisted.
  const harness = await defineHarness({ name: 'nightfix-scout', sandbox: 'local' }).start()
  try {
    const scout = harness.defineAgentProcess({
      name: 'github-scout',
      main: ctx => scan(scope, counts, ctx.signal, transport)
    })
    const result = await scout.start()
    if (result.error) throw result.error
    if (result.record.status !== 'stopped' || !result.value) throw new ScoutFailure('Omega Scout did not complete')
    return result.value
  } finally {
    await harness.stop()
  }
}

export async function runScout(scope: Scope, dataDir: string, transport: typeof fetch) {
  const dir = directory(join(directory(dataDir, true), 'scout'), true)
  const runId = randomUUID()
  const counts = newCounts()
  const run = { runId, startedAt: new Date().toISOString(), repository, scope, perPage, maxPages, counts }
  const path = join(dir, `${runId}.json`)
  let result
  try {
    result = await runProcess(scope, counts, transport)
  } catch (error) {
    const message = error instanceof ScoutFailure ? error.message : 'Omega Scout failed'
    const summary = { ...run, finishedAt: new Date().toISOString(), status: 'failed', error: message }
    atomic(path, JSON.stringify(summary) + '\n')
    return summary
  }
  const summary = { ...run, finishedAt: new Date().toISOString(), status: 'success', partial: result.partial }
  atomic(path, JSON.stringify(summary) + '\n')
  return { ...summary, candidates: result.candidates }
}

if (import.meta.main) {
  try {
    const scope = parseArgs(process.argv.slice(2))
    const result = await runScout(scope, fileURLToPath(new URL('../../.data', import.meta.url)), fetch)
    if ('error' in result) {
      console.error(JSON.stringify(result))
      process.exitCode = 1
    } else {
      console.log(JSON.stringify(result))
    }
  } catch (error) {
    console.error(error instanceof ScoutFailure ? error.message : 'Scout local storage unavailable')
    process.exitCode = 1
  }
}
