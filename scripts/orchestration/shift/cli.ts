import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensure, uuid } from '../../omega-tirion/storage.ts'
import { sha } from '../github/scout.ts'
import { inspect, plan, runShift } from './queue.ts'
import { limits } from './state.ts'

const usage = `npm run shift -- plan [--base <full SHA>]
npm run shift -- start --local --base <full SHA> --max-jobs <1..5> --max-minutes <1..420>
npm run shift -- status --run-id <UUID>
npm run shift -- resume --run-id <UUID>
npm run shift -- report --run-id <UUID>`

export function parseArgs(args: string[]) {
  const [action, flag, value, base, jobsFlag, jobs, minutesFlag, minutes] = args
  if (!args.length) return { action: 'usage' } as const
  if (action === 'plan') {
    if (args.length === 1) return { action } as const
    ensure(args.length === 3 && flag === '--base')
    sha(value)
    return { action, base: value } as const
  }
  if (action === 'start') {
    ensure(args.length === 8 && flag === '--local' && value === '--base' && jobsFlag === '--max-jobs' &&
      minutesFlag === '--max-minutes' && /^[1-5]$/.test(jobs) && /^[1-9]\d{0,2}$/.test(minutes))
    sha(base)
    const bounds = { maxJobs: Number(jobs), maxMinutes: Number(minutes) }
    limits(bounds)
    return { action, local: true, base, ...bounds } as const
  }
  ensure(args.length === 3 && flag === '--run-id' && uuid.test(value))
  if (action === 'resume') return { action, runId: value } as const
  ensure(action === 'status' || action === 'report')
  return { action, runId: value } as const
}

if (import.meta.main) {
  const repo = fileURLToPath(new URL('../../../', import.meta.url))
  const data = join(repo, '.data')
  const cancel = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => cancel.abort())
  cancel.signal.addEventListener('abort', () => setTimeout(() => process.exit(1), 10_000).unref())
  try {
    const cmd = parseArgs(process.argv.slice(2))
    if (cmd.action === 'usage') console.log(usage)
    else if (cmd.action === 'plan') console.log(JSON.stringify(await plan({ repo, data }, cmd.base)))
    else if (cmd.action === 'start' || cmd.action === 'resume') {
      const result = await runShift({ repo, data }, cmd, { signal: cancel.signal,
        started: id => console.error('NightFix shift:', id) })
      console.log(JSON.stringify(result))
      if (result.status !== 'drained' || result.verified !== result.jobs.length) process.exitCode = 1
    } else console.log(JSON.stringify(inspect(data, cmd.runId, cmd.action === 'report')))
  } catch {
    console.error('Shift blocked: check arguments, clean base, pending shift, lock and private evidence.\n' + usage)
    process.exitCode = 2
  }
}
