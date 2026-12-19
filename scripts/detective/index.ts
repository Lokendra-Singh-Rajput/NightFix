import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineHarness } from '@future-agi/omega-sdk'
import { original } from '../omega-tirion/fixture.ts'
import { atomic, directory } from '../omega-tirion/storage.ts'
import { newCounts, rankIssues, ScoutFailure } from '../scout/github.ts'
import { identifiers, investigate } from './investigate.ts'

const limit = 16 * 1024
const localId = 'local:demo' // One fixed input slot, never a GitHub issue reference.

function readIssue(dir: string) {
  const fd = openSync(join(dir, 'issue.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > limit) throw new Error()
    const bytes = Buffer.alloc(stat.size + 1)
    if (readSync(fd, bytes) !== stat.size) throw new Error()
    const item = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, stat.size)))
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        (item.body != null && typeof item.body !== 'string') || typeof item.title !== 'string' ||
        Array.from(item.title).length > 160) throw new Error()
    // Keep the body and extraneous fields out of even the in-memory Scout response.
    const { number, state, title, labels, repository_url } = item
    return Response.json([{ number, state, title, labels, repository_url, ...('pull_request' in item && { pull_request: true }) }])
  } finally { closeSync(fd) }
}

// Only a boolean can cross the offline Scout boundary. No title, body or issue identifier.
export type LocalCandidate = { localId: typeof localId, matchesFixture: boolean }
type Skipped = { status: 'not-diagnosed', reason: 'missing-input' | 'invalid-input' | 'no-eligible-bug' }

export async function selectBug(dataDir: string, signal: AbortSignal): Promise<LocalCandidate | Skipped> {
  const dir = directory(join(directory(dataDir, true), 'detective'), true)
  let page: Response
  try {
    page = readIssue(dir)
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'
    return { status: 'not-diagnosed', reason: missing ? 'missing-input' : 'invalid-input' }
  }
  // No network fallback or Scout run summary. Use only the validated, ranked open candidates.
  let ranked
  try {
    ranked = await rankIssues('open', newCounts(), signal, async () => page)
  } catch (error) {
    if (!(error instanceof ScoutFailure) || signal.aborted) throw error
    return { status: 'not-diagnosed', reason: 'invalid-input' }
  }
  const candidate = ranked.candidates[0]
  if (candidate?.priority !== 1) return { status: 'not-diagnosed', reason: 'no-eligible-bug' }
  return { localId, matchesFixture: identifiers(candidate.title).has('inclusiveDays') }
}

export async function runDetective(dataDir: string, candidate?: LocalCandidate) {
  const dir = directory(join(directory(dataDir, true), 'detective'), true)
  const harness = await defineHarness({ name: 'nightfix-detective', sandbox: 'local' }).start()
  try {
    const detective = harness.defineAgentProcess({
      name: 'local-detective',
      async main(ctx) {
        const selected = candidate ?? await selectBug(dataDir, ctx.signal)
        if ('status' in selected) return { localId, investigation: selected }
        return { localId: selected.localId, investigation: investigate(selected.matchesFixture ? 'inclusiveDays' : '', original) }
      }
    })
    const result = await detective.start()
    if (result.error || result.record.status !== 'stopped' || !result.value) throw new Error('Detective failed')
    const { investigation } = result.value
    const checks = 'observations' in investigation ? investigation.observations.checks : []
    const run = {
      mode: 'local-demo' as const, localId: result.value.localId, runId: randomUUID(),
      localMetrics: { boundaryChecks: checks.length, mismatches: checks.filter(c => c.actual !== c.expected).length }
    }
    const metadata = {
      ...run, status: investigation.status,
      reason: investigation.status === 'not-diagnosed' ? investigation.reason : undefined
    }
    atomic(join(dir, `${run.runId}.json`), JSON.stringify(metadata) + '\n')
    return { ...run, investigation }
  } finally { await harness.stop() }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length !== 1 || args[0] !== '--local-demo') {
    console.error('Usage: npm run detective -- --local-demo')
    process.exitCode = 1
  } else {
    try {
      const report = await runDetective(fileURLToPath(new URL('../../.data', import.meta.url)))
      console.log(JSON.stringify(report))
      const outcome = report.investigation
      if (outcome.status === 'not-diagnosed' && ['missing-input', 'invalid-input'].includes(outcome.reason)) process.exitCode = 1
    } catch {
      console.error('Local demo: Detective or private storage unavailable')
      process.exitCode = 1
    }
  }
}
