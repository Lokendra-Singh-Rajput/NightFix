import test from 'node:test'
import assert from 'node:assert/strict'
import { checkPr, parsePr } from '../scripts/guardian/pr.ts'

const repo = 'Lokendra-Singh-Rajput/NightFix'
const project = 'Lokendra-Singh-Rajput_NightFix'
const sha = 'a'.repeat(40)
const different = 'b'.repeat(40)
const head = { number: 42, state: 'open', head: { sha, ref: 'test' }, base: { ref: 'main', repo: { full_name: repo } } }
const row = { key: '42', branch: 'test', base: 'main', commit: { sha }, status: { qualityGateStatus: 'OK' } }
const analysis = { pullRequests: [row] }

async function request(...responses: (Response | Error)[]) {
  const requests: Request[] = []
  const result = await checkPr(42, async (url, init) => {
    requests.push(new Request(url, init))
    const next = responses.shift()
    if (next instanceof Error) throw next
    assert.ok(next)
    return next
  })
  const github = `https://api.github.com/repos/${repo}/pulls/42`
  const sonar = `https://sonarcloud.io/api/project_pull_requests/list?project=${project}`
  assert.deepEqual(requests.map(r => r.url), [github, sonar, github].slice(0, requests.length))
  assert.equal(responses.length, 0)
  for (const req of requests) {
    assert.equal(req.method, 'GET')
    assert.equal(req.redirect, 'error')
    assert.equal(req.credentials, 'omit')
    assert.equal(req.cache, 'no-store')
    assert.deepEqual([...req.headers], [['accept', 'application/json']])
    assert.equal(req.body, null)
  }
  assert.doesNotMatch(JSON.stringify(result), /private|token|message|synthetic/)
  return result
}

function verify(data: unknown, last = head) {
  return request(Response.json(head), Response.json(data), Response.json(last))
}

test('PR selection is one safe positive decimal number, never a repo, URL, flag or shell string', async () => {
  assert.equal(parsePr(['--pr', '42']), 42)
  for (const value of ['0', '-2', '1.2', '01', '1e2', '+1', '42\n', '42;exit', '9007199254740992', '']) {
    assert.throws(() => parsePr(['--pr', value]))
  }
  assert.throws(() => parsePr(['--pr', '42', '--project', 'other']))
  await assert.rejects(checkPr(NaN, () => assert.fail('Unexpected network')))
})

test('only an exact current published PR with OK passes; current ERROR is a gate failure, not a pending check', async () => {
  const ok = await verify({ project, pullRequests: [{ ...row, key: '41' }, { ...row, title: 'synthetic-private' }] })
  assert.deepEqual(ok, { scope: 'published_pr_head', repository: repo, project, pr: 42, headSha: sha,
    qualityGateStatus: 'OK', status: 'gate_ok', exitCode: 0 })
  const failed = await verify({ pullRequests: [{ ...row, status: { qualityGateStatus: 'ERROR' } }] })
  assert.equal(failed.status, 'gate_failed')
  assert.equal(failed.exitCode, 1)
})

test('missing and stale analyses are pending; an OK or ERROR from an earlier head cannot decide the current gate', async () => {
  for (const rows of [[], [{ ...row, key: '99' }], [{ ...row, status: {} }], [{ ...row, status: { qualityGateStatus: 'NONE' } }],
    [{ ...row, commit: { sha: different } }], [{ ...row, commit: { sha: different }, status: { qualityGateStatus: 'ERROR' } }]]) {
    const result = await verify({ pullRequests: rows })
    assert.equal(result.status, 'pending')
    assert.equal(result.exitCode, 2)
  }
})

test('rechecking GitHub blocks force pushes and changed source or target branches even on the same SHA', async () => {
  for (const last of [{ ...head, head: { ...head.head, sha: different } }, { ...head, head: { ...head.head, ref: 'other' } },
    { ...head, base: { ...head.base, ref: 'other' } }]) {
    const result = await verify(analysis, last)
    assert.equal(result.status, 'blocked')
    assert.equal(result.reason, 'head_changed')
  }
})

test('malformed responses, conflicting identity, partial analysis and ambiguous matches never yield a verdict', async () => {
  for (const change of [{ projectKey: 'elsewhere' }, { commit: { sha: sha.slice(0, 8) } }, { commit: null }, { branch: 'other' },
    { base: 'other' }, { key: 42 }, { isPartialScan: true }, { status: { ...row.status, partialScan: true } },
    { scanStatus: 'PARTIAL' }, { analysisDate: 'bad' }, { partialAnalysis: true },
    { status: { qualityGateStatus: 'ok' } }, { status: { qualityGateStatus: 'WARN' } }]) {
    assert.equal((await verify({ pullRequests: [{ ...row, ...change }] })).status, 'blocked')
  }
  for (const data of [{}, { pullRequests: [null] }, { pullRequests: [row, row] }, { ...analysis, project: 'other' },
    { ...analysis, partial: true }, { ...analysis, paging: { pageIndex: 1, total: 2 } }]) {
    assert.equal((await verify(data)).status, 'blocked')
  }
  for (const data of [{}, { ...head, number: 50 }, { ...head, state: 'closed' }, { ...head, head: { sha: 'bad' } },
    { ...head, base: { ref: 'main', repo: { full_name: 'other' } } }]) {
    assert.equal((await request(Response.json(data))).status, 'blocked')
  }
})

test('rate limits, redirects, invalid JSON, unavailable services and timeout block without raw messages or retries', async () => {
  for (const [response, reason] of [
    [new Response(null, { status: 302, headers: { location: 'https://example.invalid' } }), 'unavailable'],
    [new Response(null, { status: 429 }), 'rate_limited'],
    [new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), 'rate_limited'],
    [new Response(null, { status: 500 }), 'unavailable'], [new Error('private-token'), 'unavailable'],
    [new DOMException('private', 'TimeoutError'), 'timeout'], [new Response('private'), 'malformed'],
    [Response.json(analysis, { headers: { link: '<https://example.invalid>; rel="next"' } }), 'partial_scan'],
    [new Response('x'.repeat(1024 * 1024 + 1)), 'malformed']
  ] as const) {
    const result = await request(Response.json(head), response)
    assert.equal(result.status, 'blocked')
    assert.equal(result.reason, reason)
  }
  const final = await request(Response.json(head), Response.json(analysis), new Error('synthetic-private'))
  assert.equal(final.status, 'blocked')
  assert.equal(final.exitCode, 2)
})

test('stacked PRs use the explicit Sonar target and retain head and quality checks', async () => {
  const stacked = { ...head, base: { ...head.base, ref: 'feature/parent' } }
  const check = (change: object, last = stacked) => request(Response.json(stacked),
    Response.json({ pullRequests: [{ ...row, target: stacked.base.ref, ...change }] }), Response.json(last))
  assert.equal((await check({})).status, 'gate_ok')
  assert.equal((await check({ status: { qualityGateStatus: 'ERROR' } })).status, 'gate_failed')
  assert.equal((await check({ commit: { sha: different } })).status, 'pending')
  const wrongSource = await check({ branch: 'other' })
  assert.equal(wrongSource.status, 'blocked')
  assert.equal(wrongSource.reason, 'branch_mismatch')
  const retargeted = await check({}, head)
  assert.equal(retargeted.status, 'blocked')
  assert.equal(retargeted.reason, 'head_changed')
})

test('a matching base must never override a conflicting or malformed Sonar target', async () => {
  for (const target of ['elsewhere', '', ' main ', null, 42, ['main'], { name: 'main' }]) {
    const result = await verify({ pullRequests: [{ ...row, target }] })
    assert.equal(result.status, 'blocked')
    assert.equal(result.exitCode, 2)
  }
})
