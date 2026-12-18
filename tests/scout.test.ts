import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { maxPages, newCounts, perPage, scan, type Scope } from '../scripts/scout/github.ts'
import { parseArgs, runScout } from '../scripts/scout/index.ts'

const repo = 'Lokendra-Singh-Rajput/NightFix'
function issue(number: number, ...labels: string[]) {
  return { number, state: 'open', title: `Title ${number}`, labels: labels.map(name => ({ name })) }
}

function temporary(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'nightfix-scout-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function fixture(scope: Scope, ...pages: Response[]) {
  const requests: Request[] = []
  const transport: typeof fetch = async (url, init) => {
    requests.push(new Request(url, init))
    const response = pages.shift()
    if (!response) throw new Error('unexpected request')
    return response
  }
  function verify(total: number) {
    assert.equal(requests.length, total)
    for (const [index, request] of requests.entries()) {
      const url = new URL(request.url)
      assert.equal(request.method, 'GET')
      assert.equal(request.headers.has('authorization'), false)
      assert.equal(request.redirect, 'error')
      assert.equal(url.origin + url.pathname, `https://api.github.com/repos/${repo}/issues`)
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        state: scope, page: String(index + 1), per_page: String(perPage), sort: 'created', direction: 'asc'
      })
    }
  }
  return { transport, verify }
}

async function read(transport: typeof fetch, signal = new AbortController().signal) {
  const counts = newCounts()
  return { ...await scan('open', counts, signal, transport), counts }
}

test('only the fixed Scout modes are accepted; no repository overrides', () => {
  assert.equal(parseArgs([]), 'open')
  assert.equal(parseArgs(['--include-closed']), 'all')
  for (const args of [['--repo', 'other'], ['--include-closed', '--include-closed'], ['--token']]) {
    assert.throws(() => parseArgs(args), /Usage/)
  }
})

test('real Omega process counts mixed items but only ranks open issues; evidence excludes all content', async t => {
  const dir = temporary(t)
  const { transport, verify } = fixture('all', Response.json([
    issue(11), issue(7, 'enhancement'), issue(9, 'enhancement', 'BUG'), issue(3, ' bug '),
    { ...issue(1, 'bug'), pull_request: {}, state: 'closed' },
    { ...issue(2, 'bug'), pull_request: { url: 'private-pr' } },
    { ...issue(4, 'bug'), state: 'closed' }, issue(3, 'enhancement'),
    { ...issue(8), labels: ['bug'], body: 'private-body', html_url: 'untrusted-url' }
  ]))
  const result = await runScout('all', dir, transport)
  verify(1)
  assert.ok('candidates' in result)
  assert.equal(result.status, 'success')
  assert.equal(result.partial, false)
  assert.deepEqual(result.counts, { pages: 1, fetched: 9, duplicates: 1, pullRequests: 2, closedIssues: 1, candidates: 5 })
  assert.deepEqual(result.candidates.map(c => c.number), [3, 8, 9, 7, 11])
  assert.deepEqual(result.candidates[1], {
    number: 8, title: 'Title 8', url: `https://github.com/${repo}/issues/8`, priority: 1, reason: 'bug label'
  })
  assert.doesNotMatch(JSON.stringify(result), /private-|untrusted-url/)
  const path = join(dir, 'scout', `${result.runId}.json`)
  const text = readFileSync(path, 'utf8')
  const { candidates, ...summary } = result
  assert.deepEqual(JSON.parse(text), summary)
  assert.doesNotMatch(text, /Title|private-|untrusted-url|bug label/)
  assert.equal(summary.repository, repo)
  assert.equal(summary.scope, 'all')
  assert.ok(Date.parse(summary.startedAt) <= Date.parse(summary.finishedAt))
  assert.equal(statSync(path).mode & 0o077, 0)
  assert.equal(statSync(join(dir, 'scout')).mode & 0o077, 0)
})

test('an empty open page succeeds with no candidates', async t => {
  const { transport, verify } = fixture('open', Response.json([]))
  const result = await runScout('open', temporary(t), transport)
  verify(1)
  assert.ok('candidates' in result)
  assert.deepEqual(result.candidates, [])
  assert.equal(result.partial, false)
  assert.deepEqual(result.counts, { ...newCounts(), pages: 1 })
})

test('titles are bounded display text; no terminal controls, line breaks, raw labels or bodies', async () => {
  const title = '\x1b[31m$(echo text)\x1b[0m\r\n\tA\u2028B\u202eC\x00D\x7fE\u009b F'
  const { candidates } = await read(fixture('open', Response.json([
    { ...issue(1, '\x1b[2Jsecret label'), title, body: 'secret body' },
    { ...issue(2), title: '😀'.repeat(200) }, { ...issue(3), title: '\x1b[2J' }
  ])).transport)
  assert.match(candidates[0].title, /^\$\(echo text\) A B C D E/)
  assert.equal(candidates[1].title, '😀'.repeat(160))
  assert.equal(candidates[2].title, '(no visible title)')
  for (const c of candidates) assert.doesNotMatch(c.title, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
  assert.doesNotMatch(JSON.stringify(candidates), /secret/)
})

const next = { headers: { link: '<https://example.invalid/elsewhere?page=99>; rel="next"' } }

test('pagination never follows supplied URLs, repeats work or promotes conflicting PR/closed observations', async () => {
  const { transport, verify } = fixture('open',
    Response.json([issue(4), issue(1), issue(3), issue(5)], next),
    Response.json([issue(1), { ...issue(4), pull_request: {} }, { ...issue(3), state: 'closed' }, issue(3), issue(4)])
  )
  const { candidates, partial, counts } = await read(transport)
  verify(2)
  assert.deepEqual(candidates.map(c => c.number), [1, 5])
  assert.deepEqual(counts, { pages: 2, fetched: 9, duplicates: 5, pullRequests: 1, closedIssues: 1, candidates: 2 })
  assert.equal(partial, false)
})

test('full pages without Link stop at the bound and report partial results', async () => {
  const pages = Array.from({ length: maxPages }, (_, page) => Response.json(
    Array.from({ length: perPage }, (_, i) => issue(page * perPage + i + 1))))
  const { transport, verify } = fixture('open', ...pages)
  const { counts, partial } = await read(transport)
  verify(maxPages)
  assert.equal(partial, true)
  assert.equal(counts.candidates, maxPages * perPage)
})

test('rate limits, denied access and server errors fail safely without retries', async () => {
  for (const [status, headers, expected] of [
    [429, {}, /rate limit/], [403, { 'x-ratelimit-remaining': '0' }, /rate limit/],
    [403, { 'retry-after': '60' }, /rate limit/], [403, {}, /denied/],
    [401, {}, /denied/], [404, {}, /denied/], [503, {}, /server error/]
  ] as const) {
    const { transport, verify } = fixture('open', Response.json({ message: 'private-message' }, { status, headers }))
    await assert.rejects(read(transport), error => {
      assert.match(String(error), expected)
      assert.doesNotMatch(String(error), /private/)
      return true
    })
    verify(1)
  }
  await assert.rejects(read(async () => { throw new Error('private') }), /^Error: GitHub network or server error$/)
  const controller = new AbortController()
  await assert.rejects(read(async (_, init) => {
    controller.abort()
    init?.signal?.throwIfAborted()
    return Response.json([])
  }, controller.signal), /timed out or was cancelled/)
})

test('malformed pages and fields never turn into empty successes', async () => {
  for (const data of [null, {}, 'not a list', [null], [{}], [issue(0)], [issue(1.5)],
    [{ ...issue(1), state: 'unknown' }], [{ ...issue(1), title: null }], [{ ...issue(1), labels: [null] }],
    [{ ...issue(1), repository_url: 'elsewhere' }], Array(perPage + 1).fill(issue(1))]) {
    await assert.rejects(read(fixture('open', Response.json(data)).transport), /Malformed/)
  }
  await assert.rejects(read(fixture('open', new Response('{', { headers: { 'content-type': 'application/json' } })).transport), /Malformed/)
})

test('a failed later page records only safe failure metadata and prior counts, not partial work', async t => {
  const dir = temporary(t)
  const { transport, verify } = fixture('open', Response.json([issue(1)], next),
    Response.json({ message: 'secret\x1b[2J' }, { status: 429 }))
  const result = await runScout('open', dir, transport)
  verify(2)
  assert.ok('error' in result)
  assert.equal(result.status, 'failed')
  assert.equal(result.counts.pages, 1)
  assert.match(result.error, /rate limit/)
  assert.ok(!('candidates' in result))
  const text = readFileSync(join(dir, 'scout', `${result.runId}.json`), 'utf8')
  assert.deepEqual(JSON.parse(text), result)
  assert.doesNotMatch(text, /secret|Title/)
})
