import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensure, uuid } from '../../omega-tirion/storage.ts'
import { repository } from '../../scout/github.ts'
import { checkout, diagnose } from './checkout.ts'
import { publish, remote } from './publish.ts'
import { positive } from './scout.ts'
import { scout } from './stages.ts'
import { preview, recheck, type Context } from './workflow.ts'

export function parseArgs(args: string[]) {
  const [action = 'scan', flag, value, hashFlag, digest] = args
  if (action === 'scan' || action === 'preview') {
    if (args.length <= 1) return { action, issue: undefined } as const
    ensure(args.length === 3 && flag === '--issue' && /^[1-9]\d*$/.test(value))
    const issue = Number(value)
    positive(issue)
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
  if (command.action === 'scan') {
    const pin = await scout(ctx.repo, command.issue, ctx.transport, AbortSignal.timeout(90_000))
    if (!pin) return { repository, status: 'idle', modelCalls: 0 }
    checkout(ctx.repo, pin, root => diagnose(root, pin.issue.caseId))
    return { repository, status: 'eligible', modelCalls: 0, ...pin }
  }
  if (command.action === 'recheck') return recheck(ctx, command.runId)
  if (command.action === 'publish') return publish(ctx, command.runId, command.digest)
  if (command.action === 'verify') return remote(ctx, command.runId, command.digest)
  const started = (id: string) => console.error('NightFix GitHub:', id)
  return preview(ctx, command.action === 'resume' ? { resume: command.runId, started } : { issue: command.issue, started })
}

if (import.meta.main) {
  const repo = fileURLToPath(new URL('../../../', import.meta.url))
  try {
    const result = await run({ repo, data: join(repo, '.data'), transport: fetch }, process.argv.slice(2))
    console.log(JSON.stringify(result))
    if (!['idle', 'eligible', 'local_verified', 'draft', 'remote_verified'].includes(result.status)) process.exitCode = 1
  } catch {
    console.error('NightFix blocked: invalid arguments, unsupported input, unavailable service or inconsistent evidence. See README Phase 4B.')
    process.exitCode = 2
  }
}
