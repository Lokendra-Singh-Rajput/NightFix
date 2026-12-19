import { isDeepStrictEqual as same } from 'node:util'
import { get } from '../../guardian/pr.ts'
import { ensure } from '../../omega-tirion/storage.ts'
import { newCounts, rankIssues, repository } from '../../scout/github.ts'
import { parseContract } from './contract.ts'

export const api = `https://api.github.com/repos/${repository}`
export function sha(value: unknown): asserts value is string {
  ensure(typeof value === 'string' && /^[a-f0-9]{40}$/.test(value))
}
export function positive(value: unknown): asserts value is number {
  ensure(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
}
export function object(value: unknown): asserts value is Record<string, unknown> {
  ensure(value && typeof value === 'object' && !Array.isArray(value))
}

function eligible(item: unknown) {
  object(item)
  positive(item.number)
  ensure(item.repository_url === api && ['open', 'closed'].includes(String(item.state)) && Array.isArray(item.labels))
  if ('pull_request' in item || item.state !== 'open' || item.author_association !== 'OWNER') return
  const labels = item.labels.map(label => {
    object(label)
    ensure(typeof label.name === 'string')
    return label.name
  })
  if (!labels.includes('bug') || !labels.includes('nightfix:repair')) return
  const caseId = parseContract(item.body)
  if (caseId < 0) return
  ensure(typeof item.updated_at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(item.updated_at))
  return { number: item.number, updated: item.updated_at, caseId }
}
export type Issue = NonNullable<ReturnType<typeof eligible>>

export async function select(issue: number | undefined, transport: typeof fetch, signal: AbortSignal) {
  if (issue !== undefined) {
    positive(issue)
    const item = await get(`${api}/issues/${issue}`, transport, signal)
    ensure(item.number === issue)
    return eligible(item)
  }
  const allowed = new Map<number, Issue>()
  const counts = newCounts()
  const { candidates, partial } = await rankIssues('open', counts, signal, transport, item => {
    const candidate = eligible(item)
    if (candidate) allowed.set(candidate.number, candidate)
  })
  ensure(!partial && !counts.duplicates)
  for (const candidate of candidates) {
    const match = allowed.get(candidate.number)
    if (!match) continue
    const current = await select(match.number, transport, signal)
    ensure(same(match, current))
    return match
  }
}

export async function main(transport: typeof fetch, signal: AbortSignal) {
  const { sha: base, commit } = await get(`${api}/commits/main`, transport, signal)
  sha(base)
  object(commit)
  object(commit.tree)
  sha(commit.tree.sha)
  return { base, tree: commit.tree.sha }
}
