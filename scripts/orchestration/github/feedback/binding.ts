import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { get, project } from '../../../guardian/pr.ts'
import { ensure, hash, read } from '../../../omega-tirion/storage.ts'
import { repository } from '../../../scout/github.ts'
import { diagnostic, source } from '../diagnostic.ts'
import { checkDraft, originalMessage, publication } from '../publish.ts'
import { api, object, sha } from '../scout.ts'
import { current } from '../stages.ts'
import type { Approval, Context } from '../workflow.ts'
import { observe, rule, type Analysis } from './inspect.ts'

export function bind(ctx: Context, a: Approval, pr: number) {
  const j = publication(a)
  const id = a.target.issue.caseId
  ensure(j.pr === pr && typeof id !== 'number' && !('mode' in a.target.issue), 'Expected published v2 GitHub draft')
  const [file, test] = a.files
  ensure(file.path === source && test.path === diagnostic.resolve(id).regression)
  const origin = { repository, runId: a.runId, originalHash: a.patchHash, publicationHash: hash(read(join(a.dir, 'publication.json'))),
    issue: a.target.issue.number, revision: a.target.issue.updated, pr, branch: a.branch, base: a.target.base, tree: a.tree,
    head: j.head, sourceHash: hash(file.content), testHash: hash(test.content), mode: ctx.transport === fetch ? 'live' : 'simulated' }
  return { ctx, a, j, id, origin, text: file.content, test: test.content }
}
export type Bound = ReturnType<typeof bind>
export type Revision = { head: string, parent: string, tree: string, message: string }

export async function ref(b: Bound, signal: AbortSignal) {
  const { ref, object: target } = await get(`${api}/git/ref/heads/${b.a.branch}`, b.ctx.transport, signal)
  object(target)
  ensure(ref === `refs/heads/${b.a.branch}` && target.type === 'commit')
  sha(target.sha)
  return target.sha
}

async function commit(b: Bound, signal: AbortSignal, revision: Revision) {
  const { head, parent, tree, message } = revision
  const data = await get(`${api}/git/commits/${head}`, b.ctx.transport, signal)
  object(data.tree)
  ensure(data.sha === head && data.tree.sha === tree && data.message === message &&
    Array.isArray(data.parents) && data.parents.length === 1 && data.parents[0]?.sha === parent, 'Unexpected commit')
}

export async function refresh(b: Bound, signal: AbortSignal, revision?: Revision) {
  const { a, j, ctx } = b
  signal.throwIfAborted()
  await current(ctx.repo, a.target, ctx.transport, signal)
  await commit(b, signal, { head: j.head, parent: a.target.base, tree: a.tree, message: originalMessage(a) })
  if (revision) await commit(b, signal, revision)
  const head = revision?.head ?? j.head
  ensure(await ref(b, signal) === head, 'Unexpected branch head')
  checkDraft(await get(`${api}/pulls/${j.pr}`, ctx.transport, signal), a, { ...j, head })
  signal.throwIfAborted()
}

export async function snapshot(b: Bound, signal: AbortSignal, revision?: Revision) {
  await refresh(b, signal, revision)
  const head = revision?.head ?? b.j.head
  const result = await observe(b.j.pr, b.ctx.transport, signal, row => checkDraft(row, b.a, { ...b.j, head }))
  signal.throwIfAborted()
  return result
}

// S6353 is actionable only at the generated guard, not another regex (even on the same line).
export function attribution(b: Bound, analysis: Analysis) {
  const { text, id } = b
  ensure(analysis.repository === repository && analysis.project === project && same(analysis.rules, [rule]) &&
    analysis.candidates === analysis.count && analysis.status === 'gate_failed' && analysis.qualityGateStatus === 'ERROR' && analysis.headSha === b.j.head &&
    analysis.pr === b.j.pr && analysis.analyzedAt > 0 && analysis.count > 0 && analysis.count <= 2 &&
    analysis.spans.length === analysis.count && /^(401|403|429)$/.test(id.rule), 'Unsupported findings')
  const guard = `(?<![0-9])${id.rule}(?![0-9])`
  const offset = text.indexOf(guard)
  ensure(offset >= 0 && offset === text.lastIndexOf(guard), 'Unsupported guard')
  const line = text.slice(0, offset).split('\n').length
  const column = offset - text.lastIndexOf('\n', offset) - 1
  const starts = [column + guard.indexOf('[0-9]'), column + guard.lastIndexOf('[0-9]')]
  const spans = analysis.spans
  ensure(new Set(spans.map(s => s.start)).size === spans.length && spans.every(s => s.line === line &&
    starts.includes(s.start) && s.end === s.start + 5), 'Not introduced by the approved edit')
  const part = diagnostic.excerpt(text)
  const localLine = line - text.slice(0, text.indexOf(part)).split('\n').length + 1
  return { line: localLine, columns: spans.map(s => [s.start, s.end]), excerptHash: hash(part) }
}

export async function unchanged(b: Bound, before: Analysis, signal: AbortSignal) {
  ensure(same(await snapshot(b, signal), before), 'Analysis changed')
  attribution(b, before)
  signal.throwIfAborted()
}
