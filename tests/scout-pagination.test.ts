import test from 'node:test'
import assert from 'node:assert/strict'
import { scan, newCounts } from '../scripts/scout/github.ts'

const repository = 'https://api.github.com/repos/Lokendra-Singh-Rajput/NightFix'
const issues = `${repository}/issues`
const secondPage = `<${issues}?page=2>`

// Each response is deliberately short so only Link can cause another request.
async function scanPages(...links: string[]) {
  const requests: URL[] = []
  const transport: typeof fetch = async input => {
    const link = links[requests.length]
    requests.push(new URL(input instanceof Request ? input.url : input))
    const number = requests.length
    return Response.json([{
      number, state: 'open', title: `Issue ${number}`, labels: [], repository_url: repository
    }], { headers: link ? { Link: link } : {} })
  }
  const counts = newCounts()
  const result = await scan('open', counts, new AbortController().signal, transport)
  return { ...result, requests, counts }
}

test('Scout follows unquoted next', async () => {
  const { candidates, requests, partial } = await scanPages(`${secondPage}; rel=next`)
  assert.deepEqual(candidates.map(issue => issue.number), [1, 2])
  assert.equal(requests.length, 2)
  assert.equal(partial, false)
})

for (const [name, link] of [
  ['quoted next', `${secondPage}; rel="next"`],
  ['next in a relation list', `${secondPage}; rel="prev next"`],
  ['next before another relation', `${secondPage}; rel="next last"`],
  ['next after quoted delimiters',
    `<${issues}?page=1>; title="first, page; one"; rel=prev, ${secondPage}; title="two; pages, left"; rel=next`]
]) {
  test(`Scout follows ${name}`, async () => {
    const { candidates, requests, partial } = await scanPages(link)
    assert.deepEqual(candidates.map(issue => issue.number), [1, 2])
    assert.equal(requests.length, 2)
    assert.equal(partial, false)
  })
}

for (const [name, link] of [
  ['a URL', `<${issues}?filter=a,b;rel=next>; rel=prev`],
  ['a quoted title', `${secondPage}; title="more, items; rel=next; end"; rel=prev`],
  ['a title with an escaped quote', String.raw`${secondPage}; title="say \"hello\", then; rel=next"; rel=last`],
  ['an x-rel parameter', `${secondPage}; x-rel="next"`],
  ['a longer relation token', `${secondPage}; rel="prev next-page"`]
]) {
  test(`Scout ignores next in ${name}`, async () => {
    const { candidates, requests, partial } = await scanPages(link)
    assert.equal(requests.length, 1)
    assert.deepEqual(candidates.map(issue => issue.number), [1])
    assert.equal(partial, false)
  })
}

test('Scout uses the configured issues endpoint and increments the page instead of following the Link URL', async () => {
  const { requests } = await scanPages('<https://github.com/Lokendra-Singh-Rajput/NightFix/issues/17?page=99&state=closed>; rel="next"')
  assert.equal(requests.length, 2)
  for (const [index, url] of requests.entries()) {
    assert.equal(url.origin + url.pathname, issues)
    assert.deepEqual(url.searchParams.getAll('page'), [String(index + 1)])
    assert.equal(url.searchParams.get('state'), 'open')
    assert.equal(url.searchParams.get('per_page'), '100')
  }
})

test('Scout stops at five pages and reports a remaining next relation as partial', async () => {
  const links = Array.from({ length: 5 }, (_, i) => `<${issues}?page=${i + 2}>; rel=next`)
  const { requests, counts, candidates, partial } = await scanPages(...links)
  assert.deepEqual(requests.map(url => url.searchParams.get('page')), ['1', '2', '3', '4', '5'])
  assert.equal(counts.pages, 5)
  assert.deepEqual(candidates.map(issue => issue.number), [1, 2, 3, 4, 5])
  assert.equal(partial, true)
})
