import { join } from 'node:path'
import { atomic, ensure, hash, read, runPath } from '../../omega-tirion/storage.ts'
import { inspect } from '../github/feedback/inspect.ts'
import { git } from './plan.ts'

// Only reviewed public examples can be refreshed. Never enumerate private runs.
const cases = [
  { issue: 20, id: '9ddbb3c6-0240-4168-a736-b6cd20f829a2', pr: 21, file: 'scripts/guardian/pr.ts',
    head: 'c0e102f625e1c045a55f63ec06f048e4e0f61cdf' },
  { issue: 17, id: 'a05d7a85-2d9b-4147-b9c6-f5ec5f27aafd', pr: 18, file: 'scripts/scout/github.ts',
    head: '46ca3fd478d8dd75c40e2ed32fc11f4a16d44ba9' }
]
const stages = ['scout','detective_intent','detective','reproducer_intent','reproducer','red','surgeon_intent','surgeon','review']
export function summarize(text: string, patch: string, item: typeof cases[number]) {
  const r = JSON.parse(text)
  ensure(r.mode === 'actual' && r.runId === item.id && r.issue === item.issue && typeof r.base === 'string' && /^[a-f0-9]{40}$/.test(r.base))
  const e = r.events
  ensure(Array.isArray(e) && stages.length === e.length && stages.every((stage,i) => e[i].stage === stage))
  const times = e.map(event => Date.parse(event.at))
  ensure(times.every((at,i) => Number.isFinite(at) && (!i || at >= times[i-1])))
  ensure(e[5].path === item.file && typeof e[5].testHash === 'string' && /^[a-f0-9]{64}$/.test(e[5].testHash) &&
    e[4].digest === e[5].testHash && e[5].testHash === e[8].testHash && hash(patch) === e[8].patchHash)
  const steps = [2,4,7].map(i => e[i].modelSteps)
  ensure(steps.every(n => Number.isSafeInteger(n) && n > 0))
  return { issue: item.issue, file: item.file, base: r.base, times, steps, testHash: e[5].testHash, patchHash: hash(patch) }
}

if (import.meta.main) {
  const results = []
  for (const item of cases) {
    const dir = runPath('.data/issue-repair', item.id)
    const summary = summarize(read(join(dir,'receipt.json')), read(join(dir,'candidate.diff')), item)
    const gate = await inspect(item.pr)
    ensure('headSha' in gate && gate.headSha === item.head, 'Missing or changed PR analysis')
    const diff = git('.', 'diff', '--no-ext-diff', summary.base, item.head, '--', item.file, 'tests/issue-'+item.issue+'.test.ts')
    results.push({ ...summary, pr: item.pr, head: item.head, exact: hash(diff) === summary.patchHash,
      quality: gate.qualityGateStatus, analyzed: gate.analyzedAt, findings: gate.count })
  }
  atomic('src/dashboard/issues.json', JSON.stringify(results,null,2)+'\n')
}
