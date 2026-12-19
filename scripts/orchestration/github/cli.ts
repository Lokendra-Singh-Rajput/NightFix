import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DemoFailure, ensure, uuid } from '../../omega-tirion/storage.ts'
import { repository } from '../../scout/github.ts'
import { checkout, diagnose } from './checkout.ts'
import { publish, remote } from './publish.ts'
import { positive, sha } from './scout.ts'
import { diagnostic } from './diagnostic.ts'
import { scout } from './stages.ts'
import { prepare, preview, recheck, type Context } from './workflow.ts'

export function parseArgs(args: string[]) {
  const [action = 'scan', flag, value, hashFlag, digest] = args
  if (action === 'scan' || action === 'preview') {
    if (args.length <= 1) return { action, issue: undefined } as const
    if (flag === '--example') {
      ensure(args.length === 5 && hashFlag === '--base')
      sha(digest)
      const { input } = diagnostic.parse(value)
      return { action, request: { example: input, base: digest } } as const
    }
    ensure(flag === '--issue' && /^[1-9]\d*$/.test(value))
    const issue = Number(value)
    positive(issue)
    if (args.length === 4 && hashFlag === '--v2') return { action, request: { issue } } as const
    ensure(args.length === 3)
    return { action, issue } as const
  }
  ensure(flag === '--run-id' && uuid.test(value))
  if (action === 'resume' || action === 'recheck') {
    ensure(args.length === 3)
    return { action, runId: value } as const
  }
  ensure((action === 'publish' || action === 'verify') && args.length === 5 && hashFlag === '--patch-hash' && /^[0-9a-f]{64}$/.test(digest))
  return { action, runId: value, digest } as const
}

export async function run(ctx: Context, args: string[]) {
  const command = parseArgs(args)
  const started = (id: string) => console.error('NightFix repair:', id)
  if (command.request) {
    if (command.action === 'preview') return preview(ctx, { request: command.request, started })
    const { base, tree, blob, testsBlob, issue } = await prepare(ctx, command.request, AbortSignal.timeout(90_000))
    return { repository, version: 2, mode: 'mode' in issue ? 'local' : 'github', status: 'eligible', modelCalls: 0,
      base, tree, blob, testsBlob }
  }
  if (command.action === 'scan') {
    const pin = await scout(ctx.repo, command.issue, ctx.transport, AbortSignal.timeout(90_000))
    if (!pin) return { repository, status: 'idle', modelCalls: 0 }
    checkout(ctx.repo, pin, root => diagnose(root, pin.issue.caseId))
    return { repository, status: 'eligible', modelCalls: 0, ...pin }
  }
  if (command.action === 'recheck') return recheck(ctx, command.runId)
  if (command.action === 'publish') return publish(ctx, command.runId, command.digest)
  if (command.action === 'verify') return remote(ctx, command.runId, command.digest)
  return preview(ctx, command.action === 'resume' ? { resume: command.runId, started } : { issue: command.issue, started })
}

if (import.meta.main) {
  const repo = fileURLToPath(new URL('../../../', import.meta.url))
  try {
    const result = await run({ repo, data: join(repo, '.data'), transport: fetch }, process.argv.slice(2))
    console.log(JSON.stringify(result))
    if (!['idle', 'eligible', 'local_verified', 'draft', 'remote_verified'].includes(result.status)) process.exitCode = 1
  } catch (error) {
    const reason = error instanceof DemoFailure && /^(Already correct|Unsupported|Ambiguous|Untrusted|Stale|Not an approved|Invalid versioned)/.test(error.message)
      ? error.message : 'invalid arguments, unavailable service or inconsistent evidence'
    console.error(`NightFix blocked: ${reason}. See README Phase 4B/4C.`)
    process.exitCode = 2
  }
}
