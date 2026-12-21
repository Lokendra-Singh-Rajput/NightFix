import { isDeepStrictEqual } from 'node:util'
import { repository } from '../scout/github.ts'
import { guardianProcess } from './agent.ts'

export const project = 'Lokendra-Singh-Rajput_NightFix'
export const sonar = `https://sonarcloud.io/api/project_pull_requests/list?project=${project}`
const maxBytes = 1024 * 1024
const sha = /^[0-9a-f]{40}$/
type Block = 'malformed' | 'unavailable' | 'timeout' | 'rate_limited' | 'partial_scan' | 'head_changed' |
  'project_mismatch' | 'branch_mismatch' | 'stale_analysis' | 'missing_analysis' | 'pending_analysis'

export class Blocked extends Error {
  readonly reason: Block
  constructor(reason: Block) {
    super(reason)
    this.reason = reason
  }
}

function requireData(condition: unknown, reason: Block = 'malformed'): asserts condition {
  if (!condition) throw new Blocked(reason)
}

function object(value: unknown): asserts value is Record<string, unknown> {
  requireData(value && typeof value === 'object' && !Array.isArray(value))
}

export function parsePr(args: string[]) {
  const number = Number(args[1])
  requireData(args.length === 2 && args[0] === '--pr' && /^[1-9]\d*$/.test(args[1]) && Number.isSafeInteger(number))
  return number
}

export async function responseData(response: Response) {
  const { status, headers, body } = response
  if (status === 429 || (status === 403 && (headers.has('retry-after') || headers.get('x-ratelimit-remaining') === '0'))) {
    throw new Blocked('rate_limited')
  }
  requireData(status === 200 && !response.redirected && body, 'unavailable')
  requireData(!headers.has('content-range') && !/\brel="?next\b/i.test(headers.get('link') ?? ''), 'partial_scan')
  requireData(Number(headers.get('content-length')) <= maxBytes)
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.byteLength
    requireData(size <= maxBytes)
    chunks.push(chunk)
  }
  try {
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    object(data)
    return data
  } catch { throw new Blocked('malformed') }
}

export async function get(url: string, transport: typeof fetch, signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  try {
    const response = await transport(url, { method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/json' }, signal: deadline })
    const data = await responseData(response)
    deadline.throwIfAborted()
    return data
  } catch (error) {
    if (error instanceof Blocked) throw error
    const timeout = deadline.aborted || (error instanceof Error && error.name === 'TimeoutError')
    throw new Blocked(timeout ? 'timeout' : 'unavailable')
  }
}

export function head(data: Record<string, unknown>, pr: number) {
  const { head, base } = data
  object(head)
  object(base)
  object(base.repo)
  requireData(data.number === pr && data.state === 'open' && base.repo.full_name === repository)
  requireData(typeof head.sha === 'string' && sha.test(head.sha) && typeof head.ref === 'string' && head.ref.trim() &&
    typeof base.ref === 'string' && base.ref.trim())
  return { sha: head.sha, branch: head.ref, base: base.ref }
}

export function complete(value: Record<string, unknown>) {
  for (const key of ['partial', 'isPartial', 'partialScan', 'isPartialScan', 'partialAnalysis', 'isPartialAnalysis', 'incomplete', 'isOrphan']) {
    requireData(!(key in value) || value[key] === false, 'partial_scan')
  }
  if ('scanStatus' in value) requireData(value.scanStatus === 'SUCCESS' || value.scanStatus === 'COMPLETE', 'partial_scan')
  for (const key of ['projectKey', 'project']) {
    if (key in value) {
      const field = value[key]
      if (typeof field === 'string') requireData(field === project, 'project_mismatch')
      else {
        object(field)
        requireData(field.key === project, 'project_mismatch')
      }
    }
  }
}

export function gate(data: Record<string, unknown>, pr: number, expected: ReturnType<typeof head>) {
  complete(data)
  const rows = data.pullRequests
  requireData(Array.isArray(rows))
  if (data.paging !== undefined) {
    object(data.paging)
    requireData(data.paging.pageIndex === 1 && data.paging.total === rows.length, 'partial_scan')
  }
  const byKey = new Map<string, Record<string, unknown>>()
  for (const item of rows) {
    object(item)
    requireData(typeof item.key === 'string' && /^[1-9]\d*$/.test(item.key) && !byKey.has(item.key))
    byKey.set(item.key, item)
  }
  const row = byKey.get(String(pr))
  requireData(row, 'missing_analysis')
  complete(row)
  if ('analysisDate' in row) requireData(typeof row.analysisDate === 'string' && Number.isFinite(Date.parse(row.analysisDate)))
  const destination = 'target' in row ? row.target : row.base
  requireData(row.branch === expected.branch && destination === expected.base, 'branch_mismatch')
  object(row.commit)
  requireData(typeof row.commit.sha === 'string' && sha.test(row.commit.sha))
  requireData(row.commit.sha === expected.sha, 'stale_analysis')
  requireData(row.status, 'pending_analysis')
  object(row.status)
  complete(row.status)
  const quality = row.status.qualityGateStatus
  if (quality === 'NONE' || quality === 'PENDING' || quality === undefined) throw new Blocked('pending_analysis')
  requireData(quality === 'OK' || quality === 'ERROR')
  return { quality, analysisDate: row.analysisDate }
}

export async function checkPr(pr: number, transport: typeof fetch = fetch,
  validateRepair?: (data: Record<string, unknown>) => void) {
  requireData(Number.isSafeInteger(pr) && pr > 0)
  const target = { scope: 'published_pr_head', repository, project, pr }
  try {
    return await guardianProcess(async (_root, _processId, signal) => {
      const url = `https://api.github.com/repos/${repository}/pulls/${pr}`
      async function current() {
        const data = await get(url, transport, signal)
        validateRepair?.(data)
        return head(data, pr)
      }
      const first = await current()
      const analysis = await get(sonar, transport, signal)
      const last = await current()
      requireData(isDeepStrictEqual(first, last), 'head_changed')
      const { quality: qualityGateStatus } = gate(analysis, pr, first)
      const result = { ...target, headSha: first.sha, qualityGateStatus }
      return qualityGateStatus === 'OK'
        ? { ...result, status: 'gate_ok' as const, exitCode: 0 }
        : { ...result, status: 'gate_failed' as const, exitCode: 1 }
    })
  } catch (error) {
    const reason = error instanceof Blocked ? error.reason : 'unavailable'
    const pending = reason === 'missing_analysis' || reason === 'pending_analysis' || reason === 'stale_analysis'
    return { ...target, status: pending ? 'pending' as const : 'blocked' as const, reason, exitCode: 2 }
  }
}

if (import.meta.main) {
  try {
    const result = await checkPr(parsePr(process.argv.slice(2)))
    console.log(JSON.stringify(result))
    process.exitCode = result.exitCode
  } catch {
    console.error('Usage: npm run guardian:pr -- --pr <positive number>')
    process.exitCode = 2
  }
}
