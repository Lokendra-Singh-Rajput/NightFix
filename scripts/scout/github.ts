import { stripVTControlCharacters } from 'node:util'
import { Octokit, RequestError } from 'octokit'

const owner = 'Lokendra-Singh-Rajput'
const repo = 'NightFix'
export const repository = `${owner}/${repo}`
export const perPage = 100
export const maxPages = 5
const timeoutMs = 10_000
export type Scope = 'open' | 'all'

export function newCounts() {
  return { pages: 0, fetched: 0, duplicates: 0, pullRequests: 0, closedIssues: 0, candidates: 0 }
}

type Counts = ReturnType<typeof newCounts>
export class ScoutFailure extends Error {}

function valid(condition: unknown): asserts condition {
  if (!condition) throw new ScoutFailure('Malformed GitHub issues response')
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function classify(labels: unknown) {
  valid(Array.isArray(labels))
  const names = labels.map(label => {
    const name = object(label) ? label.name : label
    valid(typeof name === 'string' && name.trim())
    return name.trim().toLowerCase()
  })
  if (names.includes('bug')) return { priority: 1, reason: 'bug label' }
  if (names.includes('enhancement')) return { priority: 2, reason: 'enhancement label' }
  return { priority: 3, reason: 'no matching priority label' }
}

function parseItem(item: unknown) {
  valid(object(item))
  const { number, state, title, labels, repository_url } = item
  valid(typeof number === 'number' && Number.isSafeInteger(number) && number > 0)
  valid(repository_url === undefined || repository_url === `https://api.github.com/repos/${repository}`)
  valid(state === 'open' || state === 'closed')
  valid(typeof title === 'string' && title.trim())
  const ranking = classify(labels)
  if ('pull_request' in item) return { number, kind: 'pullRequests' } as const
  if (state === 'closed') return { number, kind: 'closedIssues' } as const
  const clean = stripVTControlCharacters(title).replace(/[\s\p{Cc}\p{Cf}\p{Cs}]+/gu, ' ').trim()
  return {
    number, kind: 'candidates',
    candidate: {
      number, title: Array.from(clean).slice(0, 160).join('') || '(no visible title)',
      ...ranking
    }
  } as const
}

function requestFailure(error: unknown, signal: AbortSignal) {
  if (signal.aborted) return new ScoutFailure('GitHub request timed out or was cancelled')
  if (error instanceof RequestError) {
    const headers = error.response?.headers
    if (error.status === 429 || (error.status === 403 && (headers?.['x-ratelimit-remaining'] === '0' ||
      headers?.['retry-after'] !== undefined || /rate limit/i.test(error.message)))) {
      return new ScoutFailure('GitHub rate limit reached')
    }
    if ([401, 403, 404].includes(error.status)) return new ScoutFailure('GitHub denied access or repository unavailable')
  }
  return new ScoutFailure('GitHub network or server error')
}

function hasNextLink(header: string): boolean {
  let i = 0
  function skipSpace() {
    while (header[i] === ' ' || header[i] === '\t') i++
  }

  function fieldUntil(delimiters: string) {
    const start = i
    while (i < header.length && !delimiters.includes(header.charAt(i))) i++
    return header.slice(start, i).trim().toLowerCase()
  }

  function quotedValue() {
    const start = ++i
    while (i < header.length && header[i] !== '"') {
      if (header[i] === '\\') i++
      i++
    }
    if (i >= header.length) return undefined
    const value = header.slice(start, i)
    i++
    skipSpace()
    if (i < header.length && header[i] !== ';' && header[i] !== ',') return undefined
    return value
  }

  function parameters() {
    while (header[i] === ';') {
      i++
      const name = fieldUntil('=;,')
      if (header[i] !== '=') continue
      i++
      skipSpace()
      if (header[i] !== '"') {
        const value = fieldUntil(';,')
        if (name === 'rel' && value === 'next') return true
        continue
      }

      const value = quotedValue()
      if (value === undefined) return false
      if (name === 'rel') {
        const relations = value.replace(/\\(.)/g, '$1').toLowerCase().split(/[ \t]+/)
        if (relations.includes('next')) return true
      }
    }
    return undefined
  }

  while (i < header.length) {
    skipSpace()
    if (header[i] === ',') {
      i++
      continue
    }
    // The target is opaque: even commas and semicolons belong to the URL.
    if (header[i] !== '<') return false
    const end = header.indexOf('>', i + 1)
    if (end === -1) return false
    i = end + 1
    skipSpace()

    const result = parameters()
    if (result !== undefined) return result
    if (i < header.length && header[i] !== ',') return false
  }
  return false
}

export async function scan(scope: Scope, counts: Counts, signal: AbortSignal, transport: typeof fetch) {
  const { partial, candidates } = await rankIssues(scope, counts, signal, transport)
  return { partial, candidates: candidates.map(({ number, title, ...ranking }) => ({
    number, title, url: `https://github.com/${repository}/issues/${number}`, ...ranking
  })) }
}

// Local inputs share the entire Scout pipeline but must never acquire GitHub links.
export async function rankIssues(scope: Scope, counts: Counts, signal: AbortSignal, transport: typeof fetch,
  observe?: (item: unknown) => void) {
  const quiet = { debug() {}, info() {}, warn() {}, error() {} }
  const github = new Octokit({
    retry: { enabled: false }, throttle: { enabled: false }, log: quiet,
    request: { fetch: transport, redirect: 'error', log: quiet }
  })
  const items = new Map<string, ReturnType<typeof parseItem>>()
  let partial = false
  for (let page = 1; page <= maxPages; page++) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    const response = await github.rest.issues.listForRepo({
      owner, repo, state: scope, sort: 'created', direction: 'asc', page, per_page: perPage,
      request: { signal: deadline }
    }).catch(error => { throw requestFailure(error, deadline) })
    if (deadline.aborted) throw requestFailure(undefined, deadline)
    const { data, headers, status } = response
    valid(status === 200 && Array.isArray(data) && data.length <= perPage)
    const batch = data.map(parseItem)
    if (observe) data.forEach(observe)
    counts.pages++
    counts.fetched += batch.length
    for (const item of batch) {
      const key = `${repository}#${item.number}`
      const prior = items.get(key)
      if (prior) {
        counts.duplicates++
        // A contradictory observation must never turn a PR or closed issue into work.
        if (prior.kind === 'pullRequests' || item.kind === 'candidates') continue
        counts[prior.kind]--
      }
      items.set(key, item)
      counts[item.kind]++
    }
    // Use Link only as a hint, never as a request target. A full final page may be truncated.
    partial = data.length === perPage || hasNextLink(headers.link ?? '')
    if (!partial) break
  }
  const candidates = [...items.values()].flatMap(item => item.kind === 'candidates' ? [item.candidate] : [])
  candidates.sort((a, b) => a.priority - b.priority || a.number - b.number)
  return { partial, candidates }
}
