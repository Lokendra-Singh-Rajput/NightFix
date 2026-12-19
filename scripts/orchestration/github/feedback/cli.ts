import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePr } from '../../../guardian/pr.ts'
import { ensure, uuid } from '../../../omega-tirion/storage.ts'
import { inspect } from './inspect.ts'
import { runFeedback, type Command } from './workflow.ts'

export function parseCommand(args: string[]): Command {
  const [action, , , idFlag, runId, originalFlag, originalHash, patchFlag, patchHash] = args
  if (!['correct', 'resume', 'retry', 'update', 'verify'].includes(action)) throw new Error('Unknown command')
  const pr = parsePr(args.slice(1, 3))
  const digest = /^[a-f0-9]{64}$/
  ensure(idFlag === '--run-id' && uuid.test(runId) && originalFlag === '--original-hash' && digest.test(originalHash))
  if (action === 'update' || action === 'verify') {
    ensure(args.length === 9 && patchFlag === '--patch-hash' && digest.test(patchHash) && patchHash !== originalHash)
    return { action, pr, runId, originalHash, patchHash }
  }
  ensure(args.length === 7 && (action === 'correct' || action === 'resume' || action === 'retry'))
  return { action, pr, runId, originalHash }
}

export async function feedback(args: string[], transport = fetch, signal?: AbortSignal) {
  if (args[0] === 'inspect') return inspect(parsePr(args.slice(1)), transport,
    signal && AbortSignal.any([signal, AbortSignal.timeout(90_000)]))
  const repo = fileURLToPath(new URL('../../../../', import.meta.url))
  return runFeedback({ repo, data: join(repo, '.data'), transport }, parseCommand(args), { signal })
}

if (import.meta.main) {
  const cancel = new AbortController()
  const deadline = setTimeout(() => cancel.abort(), 960_000).unref()
  cancel.signal.addEventListener('abort', () => setTimeout(() => process.exit(2), 10_000).unref())
  for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => cancel.abort())
  try {
    const result = await feedback(process.argv.slice(2), fetch, cancel.signal)
    console.log(JSON.stringify(result))
    process.exitCode = result.exitCode
  } catch (error) {
    const safe = ['Attempts exhausted', 'Attempt already exists', 'Unknown command', 'Expected published v2 GitHub draft',
      'Missing published draft', 'Unexpected commit', 'Unexpected branch head', 'Stale target', 'Not an approved GitHub repair',
      'Wrong correction digest', 'Ineligible attempt status', 'Unresolved dispatch or inconsistent timeline', 'No retryable rejection',
      'Correction deadline expired', 'Analysis changed', 'Missing approval intent']
    const reason = error instanceof Error && safe.includes(error.message) ? error.message : 'invalid command, evidence, draft binding or service unavailable'
    console.error(`NightFix feedback blocked: ${reason}. See README Phase 4D.`)
    process.exitCode = 2
  } finally { clearTimeout(deadline) }
}
