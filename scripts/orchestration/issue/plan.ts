import { execFileSync } from 'node:child_process'
import { get } from '../../guardian/pr.ts'
import { ensure, hash } from '../../omega-tirion/storage.ts'
import { api, positive, sha } from '../github/scout.ts'

export function git(root: string, ...args: string[]) {
  return execFileSync('/usr/bin/git', ['--no-replace-objects', ...args], { cwd: root, encoding: 'utf8',
    timeout: 15000, maxBuffer: 4_000_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' } })
}

export async function issue(number: number, transport: typeof fetch, signal: AbortSignal) {
  positive(number)
  const row = await get(`${api}/issues/${number}`, transport, signal)
  ensure(row.repository_url === api && row.number === number && !('pull_request' in row) &&
    row.state === 'open' && row.author_association === 'OWNER' && Array.isArray(row.labels) &&
    row.labels.some(label => label?.name === 'bug'), 'Expected an open owner-authored NightFix bug')
  const { title, body, updated_at: updated } = row
  ensure(typeof title === 'string' && title.trim() && title.length <= 256 &&
    typeof body === 'string' && body.trim() && body.length <= 6000 &&
    typeof updated === 'string' && Number.isFinite(Date.parse(updated)), 'Unsupported issue content')
  return { number, title, body, updated }
}

function terms(text: string) {
  return new Set(text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])
}

// Only regular TypeScript source blobs from a pinned commit, never working files.
export function snapshot(repo: string, base: string) {
  sha(base)
  ensure(git(repo, 'rev-parse', 'HEAD').trim() === base, 'Base must match HEAD')
  const files = new Map<string, string>()
  let total = 0
  for (const row of git(repo, 'ls-tree', '-rz', base, '--', 'src', 'server', 'scripts').split('\0')) {
    const m = /^100644 blob ([a-f0-9]{40})\t((?:scripts|src|server)\/[a-zA-Z0-9_/-]+\.ts)$/.exec(row)
    if (!m) continue
    const text = git(repo, 'cat-file', 'blob', m[1])
    total += Buffer.byteLength(text)
    ensure(total <= 2_000_000 && files.size < 250 && !text.includes('\0'))
    files.set(m[2], text)
  }
  return files
}

export function plan(repo: string, base: string, ticket: Awaited<ReturnType<typeof issue>>) {
  const files = snapshot(repo, base)
  const title = terms(ticket.title), body = terms(ticket.body)
  const index = [...files].map(([path, text]) => ({path, words: terms(text), names: terms(path)}))
  const query = [...new Set([...title, ...body])].map(word => ({
    word, weight: title.has(word) ? 3 : 1,
    frequency: index.filter(item => item.words.has(word)).length
  }))
  const candidates = index.map(({path, words, names}) => {
    let score = 0
    for (const {word, frequency, weight} of query) {
      if (names.has(word) && word !== 'scripts') score += 6 * weight
      if (words.has(word)) score += weight * Math.log(index.length / frequency)
    }
    return { path, score: Math.round(score * 100) }
  }).filter(x => x.score > 0 && files.get(x.path)!.length <= 24000)
    .sort((a,b) => b.score - a.score || a.path.localeCompare(b.path, 'en')).slice(0, 5)
  ensure(candidates.length > 0, 'No matching TypeScript source')
  const facts = { base, issue: ticket.number, issueHash: hash(JSON.stringify(ticket)), candidates }
  return { files, ticket, summary: { ...facts, pin: hash(JSON.stringify(facts)) } }
}
export type Plan = ReturnType<typeof plan>
