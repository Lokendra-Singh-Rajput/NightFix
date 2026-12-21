import test from 'node:test'
import assert from 'node:assert/strict'
import { feedback, parseCommand } from '../scripts/orchestration/github/feedback/cli.ts'
import { project, sonar } from '../scripts/guardian/pr.ts'
import { repository } from '../scripts/scout/github.ts'
import { source } from '../scripts/orchestration/github/diagnostic.ts'

const sha = 'a'.repeat(40)
const pr = { number: 11, state: 'open', base: { ref: 'main', repo: { full_name: repository }, sha: 'b'.repeat(40) },
  head: { sha, ref: 'feature/test', repo: { full_name: repository } } }
const row = { key: '11', branch: pr.head.ref, base: 'main', commit: { sha }, analysisDate: '2026-01-01T00:00:00Z' }
function gate(qualityGateStatus: string, change = {}) {
  return { pullRequests: [{ ...row, status: { qualityGateStatus }, ...change }] }
}
const failed = gate('ERROR')
const item = { project, component: project + ':' + source, key: 'private-key', rule: 'typescript:S6353',
  message: 'private-message', textRange: { startLine: 7, endLine: 7, startOffset: 10, endOffset: 15 } }
function page(issues: unknown[], total = issues.length, pageIndex = 1) {
  return { issues, paging: { pageIndex, pageSize: 100, total } }
}
const args = ['inspect', '--pr', '11']
async function run(...responses: unknown[]) {
  const calls: Request[] = []
  const result = await feedback(args, async (url, init) => {
    calls.push(new Request(url, init))
    const value = responses.shift()
    return value instanceof Response ? value : Response.json(value)
  })
  assert.equal(responses.length, 0)
  const github = 'https://api.github.com/repos/' + repository + '/pulls/11'
  const search = 'https://sonarcloud.io/api/issues/search?componentKeys=' + project + '&pullRequest=11&resolved=false&p='
  const urls = [github, sonar, search + '1&ps=100']
  if (calls[3]?.url.startsWith(search)) urls.push(search + '2&ps=100')
  urls.push(sonar, github)
  assert.deepEqual(calls.map(r => r.url), urls.slice(0, calls.length))
  for (const r of calls) {
    assert.equal(r.method, 'GET')
    assert.equal(r.credentials, 'omit')
    assert.equal(r.redirect, 'error')
    assert.deepEqual([...r.headers], [['accept', 'application/json']])
  }
  assert.doesNotMatch(JSON.stringify(result), /private|component|spans|issueHash|textRange/)
  return result
}

test('feedback rejects malformed or write-like requests before transport', async () => {
  for (const bad of [[], ['publish', '--pr', '11'], [...args, '--fix'], ['inspect', '--pr', '0']]) {
    await assert.rejects(feedback(bad, async () => assert.fail('unexpected request')), /Unknown command|malformed/)
  }
})

test('only update accepts an explicit new approval; verify binds both digests', () => {
  const binding = ['--pr', '11', '--run-id', '12345678-1234-4567-8901-123456789012', '--original-hash', 'a'.repeat(64)]
  const approval = ['--patch-hash', 'b'.repeat(64)]
  for (const action of ['correct', 'resume', 'retry']) {
    assert.equal(parseCommand([action, ...binding]).action, action)
    assert.throws(() => parseCommand([action, ...binding, ...approval]))
  }
  for (const action of ['verify', 'update']) {
    assert.equal(parseCommand([action, ...binding, ...approval]).action, action)
    for (const bad of [[], ['--patch-hash', binding[5]], [...approval, '--force'], ['--patch-hash', 'short']]) {
      assert.throws(() => parseCommand([action, ...binding, ...bad]))
    }
  }
})

test('inspect requires an explicit current OK even with zero findings', async () => {
  const ok = gate('OK')
  assert.equal((await run(pr, ok, page([]), ok, pr)).status, 'gate_ok')
  const empty = await run(pr, failed, page([]), failed, pr)
  assert.equal(empty.status, 'no_actionable_findings')
  assert.equal(empty.exitCode, 1)
  assert.equal((await run(pr, gate('PENDING'))).status, 'pending')
  assert.equal((await run(pr, { pullRequests: [] })).status, 'pending')
})

test('inspect validates every page and outputs only sanitized counts and rules', async () => {
  const rows = Array.from({length: 100}, (_, i) => ({ ...item, key: 'private-' + i, isNew: false }))
  const result = await run(pr, failed, page(rows, 101), page([item], 101, 2), failed, pr)
  assert.equal(result.status, 'gate_failed')
  assert.ok('count' in result)
  assert.equal(result.count, 101)
  assert.equal(result.candidates, 1)
  assert.deepEqual(result.rules, [item.rule])
  assert.equal((await run(pr, failed, page(rows, 101), page([rows[0]], 101, 2))).status, 'blocked')
})

test('inspect lists unique rule IDs in stable order across response permutations', async () => {
  const items = [item, { ...item, key: 'other', rule: 'typescript:S2871' }, { ...item, key: 'another' }]
  for (const rows of [items, [...items].reverse()]) {
    const result = await run(pr, failed, page(rows), failed, pr)
    assert.ok('rules' in result)
    assert.deepEqual(result.rules, ['typescript:S2871', 'typescript:S6353'])
    assert.equal(result.count, 3)
  }
})

test('inspect refuses stale heads, changed analysis, wrong base and incomplete or untrusted responses', async () => {
  const ok = gate('OK')
  const moved = { ...pr, head: { ...pr.head, sha: 'c'.repeat(40) } }
  assert.equal((await run(pr, ok, page([]), ok, moved)).status, 'stale')
  assert.equal((await run(pr, ok, page([]), gate('OK', { analysisDate: '2026-01-02T00:00:00Z' }), pr)).status, 'stale')
  assert.equal((await run(pr, gate('OK', { base: 'another' }))).status, 'blocked')
  for (const bad of [page([], 1), page([], 501), page([{ ...item, component: project + ':../private' }]),
    page([{ ...item, pullRequest: 12 }]), page([{ ...item, rule: 'private-message' }]), { ...page([]), partial: true }]) {
    assert.equal((await run(pr, ok, bad)).status, 'blocked')
  }
  assert.equal((await run(pr, ok, new Response(null, { status: 429 }))).status, 'error')
})

test('inspect never verifies a missing timestamp or a base that moved during the scan', async () => {
  const missing = gate('OK', { analysisDate: undefined })
  assert.equal((await run(pr, missing, page([]), missing, pr)).status, 'pending')
  const moved = { ...pr, base: { ...pr.base, sha: 'f'.repeat(40) } }
  const ok = gate('OK')
  assert.equal((await run(pr, ok, page([]), ok, moved)).status, 'stale')
})

test('feedback binds both Sonar observations to the stacked PR destination', async () => {
  const stacked = { ...pr, base: { ...pr.base, ref: 'feature/parent' } }
  const correct = gate('OK', { target: stacked.base.ref })
  const result = await run(stacked, correct, page([]), correct, stacked)
  assert.equal(result.status, 'gate_ok')
  const changed = await run(stacked, correct, page([]), gate('OK', { target: 'main' }))
  assert.equal(changed.status, 'blocked')
})
