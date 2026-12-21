import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensure, runs, uuid } from '../../omega-tirion/storage.ts'
import { sha } from '../github/scout.ts'
import { plan } from '../shift/queue.ts'
import { interval } from './observe.ts'
import { exportWatch, readWatch, report } from './report.ts'
import { runWatch } from './scheduler.ts'
import { bounds } from './state.ts'

const usage = `npm run watch:night -- plan [--base <full SHA>]
npm run watch:night -- start --base <full SHA> --minutes <1..420> --max-repairs <0..5>
npm run watch:night -- start --base <full SHA> --minutes <18..420> --issues <number>:<pin> [<number>:<pin> ...]
npm run watch:night -- status --run-id <UUID>
npm run watch:night -- report --run-id <UUID>
npm run watch:night -- resume --run-id <UUID>
npm run watch:night -- export --run-id <UUID>
Start/resume read public GitHub and SonarQube. A positive repair cap permits local Tirion calls.`

export function parseArgs(args: string[]) {
  const [action, flag, value, duration, minutes, cap, repairs] = args
  if (!args.length) return { action: 'usage' } as const
  if (action === 'plan') {
    if (args.length === 1) return { action } as const
    ensure(args.length === 3 && flag === '--base')
    sha(value)
    return { action, base: value } as const
  }
  if (action === 'start') {
    if (cap === '--issues') {
      ensure(flag === '--base' && duration === '--minutes' && /^[1-9]\d{0,2}$/.test(minutes))
      const approvals = args.slice(6).map(pair => {
        const match = /^([1-9]\d*):([a-f0-9]{64})$/.exec(pair)
        ensure(match)
        return { issue: Number(match[1]), pin: match[2] }
      })
      const cmd = { action, base: value, minutes: Number(minutes), maxRepairs: approvals.length, approvals } as const
      bounds(cmd)
      return cmd
    }
    ensure(args.length === 7 && flag === '--base' && duration === '--minutes' && cap === '--max-repairs' &&
      /^[1-9]\d{0,2}$/.test(minutes) && /^[0-5]$/.test(repairs))
    const cmd = { action, base: value, minutes: Number(minutes), maxRepairs: Number(repairs) } as const
    bounds(cmd)
    return cmd
  }
  ensure(args.length === 3 && flag === '--run-id' && uuid.test(value))
  if (action === 'resume') return { action, runId: value } as const
  ensure(action === 'status' || action === 'report' || action === 'export')
  return { action, runId: value } as const
}

if (import.meta.main) {
  const repo = fileURLToPath(new URL('../../../', import.meta.url))
  const data = join(repo, '.data')
  const controller = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => controller.abort())
  controller.signal.addEventListener('abort', () => setTimeout(() => process.exit(1), 10_000).unref())
  try {
    const cmd = parseArgs(process.argv.slice(2))
    if (cmd.action === 'usage') console.log(usage)
    else if (cmd.action === 'plan') console.log(JSON.stringify({ ...await plan({ repo, data }, cmd.base),
      pollMinutes: interval / 60_000, githubReadsPerCycle: 6, remoteReads: 0 }))
    else if (cmd.action === 'export') {
      exportWatch(data, runs, cmd.runId)
      console.log(`runs/public/${cmd.runId}.json`)
    } else {
      const live = cmd.action === 'start' || cmd.action === 'resume'
      const state = live ? await runWatch({ repo, data }, cmd, { signal: controller.signal,
        started: id => console.error('NightFix watch:', id) }) : readWatch(data, cmd.runId)
      const result = report(state, cmd.action !== 'status')
      if (result.summary) console.error(result.summary.join('\n'))
      console.log(JSON.stringify(result, null, 2))
      if (live && result.status !== 'finished') process.exitCode = 1
    }
  } catch {
    console.error('Watch blocked: check arguments, clean pin, ownership and private evidence.\n' + usage)
    process.exitCode = 2
  }
}
