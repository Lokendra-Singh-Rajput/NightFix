import { complete, head } from '../../guardian/pr.ts'
import { ensure, uuid } from '../../omega-tirion/storage.ts'
import { newCounts, perPage, rankIssues, repository } from '../../scout/github.ts'
import { inspect } from '../github/feedback/inspect.ts'
import { api, object, positive } from '../github/scout.ts'

export const interval = 600_000
export const pages = 2
export type Issue = { number: number, updated: number, priority: number }
export type Pull = { number: number, sha: string, covers: number | null }
export const failures = ['rate_limited', 'unavailable', 'timeout', 'partial_scan', 'invalid_data', 'malformed',
  'head_changed', 'project_mismatch', 'branch_mismatch', 'stale_analysis', 'missing_analysis', 'pending_analysis'] as const
type Failure = typeof failures[number]
export type Gate = { number: number, sha: string } & ({ error: Failure } |
  { quality: 'OK' | 'ERROR', analyzed: number, count: number, rules: string[] })
export type Observation = { issues: Issue[] | Failure, pulls: Pull[] | Failure, gate: Gate | null, github: number, sonar: number }

// A changed head stays urgent until tried. Reserve alternate turns for the
// least recently tried PR, even when one branch changes on every scan.
export class Rotation {
  previous = new Map<number, string>()
  urgent = new Set<number>()
  visited = new Map<number, number>()
  turns = 0
  priorityTurn = true
  select(pulls: Pull[]) {
    for (const p of pulls) {
      const before = this.previous.get(p.number)
      if (before && before !== p.sha) this.urgent.add(p.number)
    }
    this.previous = new Map(pulls.map(p => [p.number, p.sha]))
    const age = (p: Pull) => this.visited.get(p.number) ?? 0
    const order = [...pulls].sort((a, b) => age(a) - age(b) || a.number - b.number)
    const urgent = this.priorityTurn && order.find(p => this.urgent.has(p.number))
    const next = urgent || order[0]
    this.priorityTurn = !urgent
    if (next) {
      this.urgent.delete(next.number)
      this.visited.set(next.number, ++this.turns)
    }
    return next
  }
}

async function issues(transport: typeof fetch, signal: AbortSignal) {
  const counts = newCounts(), dates = new Map<number, number>()
  const result = await rankIssues('open', counts, signal, transport, item => {
    object(item)
    if ('pull_request' in item || item.state !== 'open') return
    positive(item.number)
    const date = item.updated_at
    ensure(typeof date === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(date) && Date.parse(date) > 0)
    dates.set(item.number, Date.parse(date))
  })
  if (result.partial || counts.duplicates) return 'partial_scan' as const
  return result.candidates.map(({ number, priority }) => ({ number, priority, updated: dates.get(number)! }))
}

function pull(row: unknown): Pull {
  object(row)
  complete(row)
  positive(row.number)
  const { sha, branch, base } = head(row, row.number)
  object(row.head)
  ensure(typeof row.draft === 'boolean')
  // Match the publisher's complete marker, not a title, incidental #ref or fork.
  const marker = typeof row.body === 'string' && /^Regression for #([1-9]\d*)\n\nNightFix repair (\S+) [a-f0-9]{64}$/.exec(row.body)
  let covers = null
  if (row.draft && marker && base === 'main' && uuid.test(marker[2]) && branch === `nightfix/repair-${marker[2]}`) {
    object(row.head.repo)
    if (row.head.repo.full_name === repository) {
      covers = Number(marker[1])
      positive(covers)
    }
  }
  // Owner-authored fixes can target a stacked branch. A leading closing
  // reference suppresses duplicate work but never authorizes a repair.
  if (covers === null && row.author_association === 'OWNER' && typeof row.body === 'string') {
    const closing = /^(?:fix(?:es|ed)?|clos(?:e|es|ed)|resolv(?:e|es|ed)) #([1-9]\d{0,14})(?=[.\s]|$)/i.exec(row.body)
    if (closing) {
      object(row.head.repo)
      if (row.head.repo.full_name === repository) covers = Number(closing[1])
    }
  }
  return { number: row.number, sha, covers }
}

async function pulls(transport: typeof fetch, signal: AbortSignal) {
  const rows = new Map<number, Pull>()
  for (let page = 1; page <= pages; page++) {
    const response = await transport(`${api}/pulls?state=open&per_page=${perPage}&page=${page}`, { signal })
    const batch: unknown = await response.json()
    ensure(Array.isArray(batch) && batch.length <= perPage)
    for (const row of batch) {
      const pr = pull(row)
      if (rows.has(pr.number)) return 'partial_scan' as const
      rows.set(pr.number, pr)
    }
    if (batch.length < perPage && !/\brel="?next\b/i.test(response.headers.get('link') ?? '')) return [...rows.values()]
  }
  return 'partial_scan' as const
}

// Bound the decoded stream too: Octokit would otherwise buffer arbitrary bodies.
async function bounded(response: Response) {
  ensure(response.body && !response.redirected && !response.headers.has('content-range'))
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const part of response.body) {
    size += part.byteLength
    ensure(size <= 1024 * 1024)
    chunks.push(part)
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  return new Response(text, { headers: response.headers })
}

export async function observe(rotation: Rotation, fetcher: typeof fetch, signal: AbortSignal,
  now: () => number, backoff: (until: number) => void): Promise<Observation> {
  let github = 0, sonar = 0, limited = false
  let failure: Failure | undefined
  const transport: typeof fetch = async (url, init) => {
    ensure(typeof url === 'string' && (!init?.method || init.method === 'GET'))
    const git = url.startsWith(`${api}/`)
    ensure(git || url.startsWith('https://sonarcloud.io/api/'))
    if (limited) throw new Error('rate_limited')
    const target = new URL(url)
    if (Number(target.searchParams.get('page')) > pages) {
      failure = 'partial_scan'
      throw new Error(failure)
    }
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    deadline.throwIfAborted()
    if (git) ensure(++github <= 6)
    else ensure(++sonar <= 7)
    try {
      const response = await fetcher(url, { method: 'GET', headers: { accept: 'application/json' },
        signal: deadline, credentials: 'omit', redirect: 'error', cache: 'no-store' })
      const { status, headers } = response
      if (status === 429 || status === 403 || headers.get('x-ratelimit-remaining') === '0') {
        limited = true
        const retry = headers.get('retry-after') ?? ''
        const at = now(), reset = Number(headers.get('x-ratelimit-reset')) * 1000
        const after = /^\d+$/.test(retry) ? at + Number(retry) * 1000 : Date.parse(retry)
        backoff(Math.min(at + 420 * 60_000, Math.max(at + 3_600_000, reset || 0, after || 0)))
      }
      if (status !== 200) {
        await response.body?.cancel()
        throw new Error('unavailable')
      }
      if (headers.has('content-range') || (/\brel="?next\b/i.test(headers.get('link') ?? '') &&
        target.pathname.endsWith('/issues') && !/\brel="next"/i.test(headers.get('link') ?? ''))) failure = 'partial_scan'
      ensure(!failure)
      const result = await bounded(response)
      deadline.throwIfAborted()
      return result
    } catch {
      failure ??= deadline.aborted ? 'timeout' : limited ? 'rate_limited' : 'unavailable'
      throw new Error(failure)
    }
  }
  async function list<T>(scan: () => Promise<T>): Promise<T | Failure> {
    failure = undefined
    if (limited) return 'rate_limited'
    try { return await scan() } catch { return failure ?? 'invalid_data' }
  }
  const ranked = await list(() => issues(transport, signal))
  const open = await list(() => pulls(transport, signal))
  const selected = Array.isArray(open) && rotation.select(open)
  let gate: Gate | null = null
  if (selected) {
    const { number, sha } = selected
    const result = await inspect(number, transport, signal)
    if (!('headSha' in result)) gate = { number, sha, error: limited ? 'rate_limited' : result.reason }
    else if (result.headSha !== sha) gate = { number, sha, error: 'head_changed' }
    else {
      const quality = result.qualityGateStatus
      ensure(quality === 'OK' || quality === 'ERROR')
      gate = { number, sha, quality, analyzed: result.analyzedAt, count: result.count, rules: result.rules }
    }
  }
  return { issues: ranked, pulls: open, gate, github, sonar }
}
