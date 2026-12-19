import { posix } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { guardianProcess } from '../../../guardian/agent.ts'
import { Blocked, complete, gate, get, head, project, sonar } from '../../../guardian/pr.ts'
import { ensure, hash } from '../../../omega-tirion/storage.ts'
import { repository } from '../../../scout/github.ts'
import { source } from '../diagnostic.ts'
import { api, object, positive, sha } from '../scout.ts'

export const rule = 'typescript:S6353'
export type Span = { line: number, start: number, end: number }
const pageSize = 100
const maxPages = 5
function requireComplete(condition: unknown): asserts condition {
  if (!condition) throw new Blocked('partial_scan')
}

function identity(row: Record<string, unknown>, pr: number) {
  complete(row)
  for (const key of ['pullRequest', 'pullRequestKey']) {
    if (key in row) ensure(row[key] === String(pr) || row[key] === pr)
  }
}

function pathOf(component: unknown) {
  ensure(typeof component === 'string' && component.startsWith(`${project}:`))
  const path = component.slice(project.length + 1)
  ensure(path.length <= 512 && /^[a-zA-Z0-9_@.+ /-]+$/.test(path) && posix.normalize(path) === path &&
    path.split('/').every(part => part && part !== '.' && part !== '..' && part.trim() === part))
  return path
}

function finding(row: unknown, pr: number) {
  object(row)
  identity(row, pr)
  const { key, rule: id, component, textRange: range } = row
  ensure(typeof key === 'string' && /^[\w:-]{1,128}$/.test(key) && row.project === project &&
    typeof id === 'string' && /^[a-z][a-z0-9-]{0,31}:S[1-9]\d{0,7}$/.test(id))
  const path = pathOf(component)
  ensure(!row.resolution && (!('resolved' in row) || row.resolved === false) &&
    (!('status' in row) || ['OPEN', 'REOPENED', 'CONFIRMED'].includes(String(row.status))) &&
    (!('issueStatus' in row) || row.issueStatus === 'OPEN' || row.issueStatus === 'CONFIRMED'))
  let span: Span | undefined
  if (range !== undefined) {
    object(range)
    const { startLine: line, endLine, startOffset: start, endOffset: end } = range
    positive(line)
    positive(endLine)
    ensure(endLine >= line && (row.line === undefined || row.line === line) && typeof start === 'number' &&
      typeof end === 'number' && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= 0)
    if (line === endLine) {
      ensure(end > start)
      span = { line, start, end }
    }
  }
  // PR search returns new-code issues. Additionally prove the exact token was introduced by this repair before dispatch.
  const candidate = id === rule && path === source && ['isNew', 'newCode', 'inNewCodePeriod'].every(k => !(k in row) || row[k] === true)
  return { key: hash(key), id, component: hash(path), span: candidate ? span : undefined }
}

async function search(pr: number, transport: typeof fetch, signal: AbortSignal) {
  const rows = new Map<string, ReturnType<typeof finding>>()
  let total: number | undefined
  for (let page = 1; page <= maxPages; page++) {
    const url = `https://sonarcloud.io/api/issues/search?componentKeys=${project}&pullRequest=${pr}&resolved=false&p=${page}&ps=${pageSize}`
    const data = await get(url, transport, signal)
    identity(data, pr)
    const { paging, issues, components } = data
    object(paging)
    complete(paging)
    requireComplete(typeof paging.total === 'number' && Number.isSafeInteger(paging.total) && paging.total >= 0 &&
      paging.total <= maxPages * pageSize && (total === undefined || total === paging.total) && paging.pageIndex === page &&
      paging.pageSize === pageSize && Array.isArray(issues) && issues.length === Math.min(pageSize, paging.total - rows.size))
    total = paging.total
    for (const [k, v] of Object.entries({ p: page, ps: pageSize, total })) requireComplete(!(k in data) || data[k] === v)
    if (components !== undefined) {
      ensure(Array.isArray(components))
      for (const c of components) {
        object(c)
        identity(c, pr)
        if (c.key === project) continue
        const path = pathOf(c.key)
        ensure(c.path === undefined || c.path === path)
      }
    }
    for (const item of issues) {
      const f = finding(item, pr)
      requireComplete(!rows.has(f.key))
      rows.set(f.key, f)
    }
    if (rows.size === total) break
  }
  requireComplete(rows.size === total)
  const ordered = [...rows.values()].sort((a, b) => a.key.localeCompare(b.key))
  const spans = ordered.flatMap(row => row.span ? [row.span] : [])
  const rules = [...new Set(ordered.map(row => row.id))].sort((a, b) => a.localeCompare(b, 'en'))
  return { count: rows.size, rules,
    issueHash: hash(JSON.stringify(ordered)), candidates: spans.length, spans }
}

export async function observe(pr: number, transport: typeof fetch, outer: AbortSignal,
  validate?: (data: Record<string, unknown>) => void) {
  positive(pr)
  const target = { repository, project, pr }
  try {
    return await guardianProcess(async (_root, _id, processSignal) => {
      const signal = AbortSignal.any([outer, processSignal])
      async function current() {
        const data = await get(`${api}/pulls/${pr}`, transport, signal)
        validate?.(data)
        const identity = head(data, pr)
        object(data.base)
        object(data.head)
        sha(data.base.sha)
        object(data.head.repo)
        ensure(typeof data.head.repo.full_name === 'string' && data.head.repo.full_name.length > 0)
        return { ...identity, baseSha: data.base.sha, repo: data.head.repo.full_name }
      }
      const first = await current()
      const analysis = async () => gate(await get(sonar, transport, signal), pr, first)
      const before = await analysis()
      const issues = await search(pr, transport, signal)
      const after = await analysis()
      if (!same(first, await current())) throw new Blocked('head_changed')
      if (!same(before, after)) throw new Blocked('stale_analysis')
      const { quality, analysisDate } = after
      if (analysisDate === undefined) throw new Blocked('missing_analysis')
      ensure(typeof analysisDate === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:?\d\d)$/.test(analysisDate))
      const analyzedAt = Date.parse(analysisDate)
      ensure(analyzedAt > 0 && analyzedAt <= Date.now() + 60_000)
      const status = quality === 'OK' ? 'gate_ok' : issues.candidates ? 'gate_failed' : 'no_actionable_findings'
      return { ...target, headSha: first.sha, qualityGateStatus: quality, analyzedAt, ...issues, status,
        exitCode: quality === 'OK' ? 0 : 1 } as const
    })
  } catch (error) {
    const reason = error instanceof Blocked ? error.reason : 'invalid_data'
    const status = reason === 'missing_analysis' || reason === 'pending_analysis' ? 'pending'
      : reason === 'stale_analysis' || reason === 'head_changed' ? 'stale'
      : ['timeout', 'unavailable', 'rate_limited'].includes(reason) ? 'error' : 'blocked'
    return { ...target, status, reason, exitCode: 2 } as const
  }
}

export async function inspect(pr: number, transport = fetch, signal = AbortSignal.timeout(90_000)) {
  const result = await observe(pr, transport, signal)
  if (!('spans' in result)) return result
  const { spans, issueHash, ...summary } = result
  return summary
}

export type Analysis = Extract<Awaited<ReturnType<typeof observe>>, { headSha: string }>
