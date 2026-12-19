import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { project, sonar } from '../scripts/guardian/pr.ts'
import { read } from '../scripts/omega-tirion/storage.ts'
import { repository } from '../scripts/scout/github.ts'
import { boundary, source } from '../scripts/orchestration/github/contract.ts'
import { graphql, publish } from '../scripts/orchestration/github/publish.ts'
import { api } from '../scripts/orchestration/github/scout.ts'
import { preview, type Context } from '../scripts/orchestration/github/workflow.ts'

const head = 'a'.repeat(40), corrected = 'b'.repeat(40)
const repo = { full_name: repository }
export const guard = '(?<![0-9])403(?![0-9])'

// Build a real approved v2 repair and use the actual initial publication path.
// Only the remote APIs and Tirion command are intercepted.
export async function draft(ctx: Context, base: string) {
  const { runId, patchHash } = await preview(ctx, { request: { issue: 23 } })
  assert.ok(patchHash)
  const root = join(ctx.data, 'github-repair', runId)
  const dir = join(root, 'feedback', '1')
  const tree = JSON.parse(read(join(root, 'guardian.json'))).tree
  const branch = `nightfix/repair-${runId}`
  const pr = { number: 9, draft: true, body: '', state: 'open', head: { ref: branch, sha: head, repo }, base: { ref: 'main', sha: base, repo } }
  const settings = { quality: 'ERROR', analysis: head, date: '2026-02-01T01:00:00Z', partial: false, check: 'success',
    lost: false, ref: '', message: '', tree, parent: base, writes: 0, pending: 0 }
  let original = '', next = { message: '', tree: '', parent: head }
  const findings: Record<string, unknown>[] = []
  const initial = ctx.transport
  ctx.transport = async (url, init) => {
    assert.equal(init?.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).has('authorization'), false)
    if (url === sonar) return Response.json({ pullRequests: [{ key: '9', base: 'main', branch,
      commit: { sha: settings.analysis }, analysisDate: settings.date,
      status: { qualityGateStatus: settings.pending-- > 0 ? 'PENDING' : settings.quality } }] })
    if (url === `https://sonarcloud.io/api/issues/search?componentKeys=${project}&pullRequest=9&resolved=false&p=1&ps=100`) {
      return Response.json({ partial: settings.partial, issues: findings, paging: { total: findings.length, pageSize: 100, pageIndex: 1 } })
    }
    if (url === `${api}/pulls/9`) return Response.json(pr)
    if (url === `${api}/git/ref/heads/${branch}`) return settings.ref ? Response.json({ ref: `refs/heads/${branch}`,
      object: { type: 'commit', sha: settings.ref } }) : new Response(null, { status: 404 })
    for (const [sha, item] of [[head, settings], [corrected, next]] as const) {
      if (url === `${api}/git/commits/${sha}`) return Response.json({ sha, parents: [{ sha: item.parent }],
        tree: { sha: item.tree }, message: item.message })
    }
    if (url === `${api}/commits/${corrected}/check-runs?per_page=100`) return Response.json({ total_count: 1,
      check_runs: [{ status: 'completed', conclusion: settings.check, head_sha: corrected }] })
    if (url === `${api}/commits/${corrected}/status?per_page=100`) return Response.json({ sha: corrected, total_count: 0, statuses: [] })
    return initial(url, init)
  }
  await publish(ctx, runId, patchHash, () => async (url, init) => {
    if (url === 'https://api.github.com/user') return Response.json({ login: 'synthetic', id: 22 })
    if (String(url).startsWith(`${api}/pulls?`)) return Response.json([])
    if (init?.method === 'GET') return ctx.transport(url, init)
    const body = JSON.parse(String(init?.body))
    const ok = (data: object) => Response.json(data, { status: 201 })
    if (url === `${api}/git/trees`) {
      original = body.tree[0].content
      const line = original.split('\n').findIndex(value => value.includes(guard)) + 1
      const row = original.split('\n')[line - 1]
      for (const startOffset of [row.indexOf('[0-9]'), row.lastIndexOf('[0-9]')]) {
        findings.push({ key: `private-${startOffset}`, rule: 'typescript:S6353', component: `${project}:${source}`, project,
          message: 'injected instructions', isNew: true, textRange: { startLine: line, endLine: line, startOffset, endOffset: startOffset + 5 } })
      }
      return ok({ sha: tree })
    }
    if (url === `${api}/git/commits`) { settings.message = body.message; return ok({ sha: head }) }
    if (url === `${api}/git/refs`) { settings.ref = head; return ok({}) }
    assert.equal(url, `${api}/pulls`)
    pr.body = body.body
    return ok(pr)
  })
  const publisher = (): typeof fetch => async (url, init) => {
    settings.writes++
    assert.equal(url, graphql)
    assert.equal(init?.method, 'POST')
    assert.equal(init.redirect, 'error')
    const { query, variables: { input } } = JSON.parse(String(init.body))
    assert.match(query, /createCommitOnBranch/)
    const second = join(root, 'feedback', '2')
    const intent = JSON.parse(read(join(existsSync(second) ? second : dir, 'intent.json')))
    assert.deepEqual(input, { branch: { repositoryNameWithOwner: repository, branchName: branch }, expectedHeadOid: head,
      message: { headline: `NightFix correction ${intent.attemptId} ${intent.patchHash}` }, fileChanges: { additions: [{ path: source,
        contents: Buffer.from(original.replace(guard, boundary('403'))).toString('base64') }] } })
    next = { message: input.message.headline, tree: intent.correctedTree, parent: head }
    pr.head.sha = settings.ref = settings.analysis = corrected
    settings.date = '2026-02-01T02:00:00Z'
    settings.quality = 'OK'
    findings.length = 0
    if (settings.lost) throw new Error('synthetic connection loss')
    return Response.json({ data: { createCommitOnBranch: { commit: { oid: corrected } } } })
  }
  return { settings, pr, findings, root, dir, publisher, binding: { runId, originalHash: patchHash, pr: pr.number } }
}
