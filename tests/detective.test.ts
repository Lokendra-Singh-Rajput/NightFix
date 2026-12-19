import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runDetective } from '../scripts/detective/index.ts'
import { investigate } from '../scripts/detective/investigate.ts'
import { hash, original } from '../scripts/omega-tirion/fixture.ts'

function sample(expression: string) {
  return `// return a constant?\n\nexport function span(lo: number, hi: number) {\n  return (\n    ${expression}\n  )\n}\n`
}

test('locates the declaration and return, measures three boundaries and proposes the smallest counterexample', () => {
  const text = sample('hi - lo')
  const result = investigate('Check `span()` on a weekend', text)
  assert.equal(result.status, 'likely-cause')
  const checks = [
    { start: 4, end: 4, expected: 1, actual: 0 },
    { start: 8, end: 9, expected: 2, actual: 1 },
    { start: 2, end: 6, expected: 5, actual: 4 }
  ]
  assert.deepEqual(result.observations, {
    file: 'days.ts', sourceHash: hash(text), functionName: 'span',
    declarationLines: { first: 3, last: 7 }, returnLines: { first: 4, last: 6 },
    expression: '(hi - lo)', contract: 'inclusive integer endpoints, start <= end', checks
  })
  assert.deepEqual(result.proposedRegression, checks[0])
  assert.match(result.inference, /short by one/)
})

test('changed arithmetic is measured, not assumed to be the same bug', () => {
  for (const [expression, reason, actual] of [
    ['1 + (hi - lo)', 'contract-satisfied', [1, 2, 5]],
    ['lo - hi', 'unrecognized-mismatch', [0, -1, -4]],
    ['1', 'unrecognized-mismatch', [1, 1, 1]]
  ] as const) {
    const result = investigate('span', sample(expression))
    assert.equal(result.status, 'not-diagnosed')
    assert.equal(result.reason, reason)
    assert.ok('observations' in result)
    assert.deepEqual(result.observations.checks.map(c => c.actual), actual)
    assert.ok(!('proposedRegression' in result))
  }
})

test('requires a unique whole identifier and rejects unsupported syntax without executing source', () => {
  const text = sample('hi - lo')
  for (const title of ['timespan', 'span2', 'span_extra', 'Span', '$span', 'éspan', 'other']) {
    assert.deepEqual(investigate(title, text), { status: 'not-diagnosed', reason: 'unknown-function' })
  }
  for (const extra of [text, text.replace('span', 'other')]) {
    assert.deepEqual(investigate('span and other', text + extra), { status: 'not-diagnosed', reason: 'ambiguous-function' })
  }
  for (const variant of [sample('process.exit(42)'), sample('hi - missing'), sample('hi * lo'),
    text.replace('lo: number', 'lo: string'), text.replace('  return', '  log(); return'),
    text.replace('}', ''), text.replace('export', 'export async'), ' '.repeat(2049) + text]) {
    assert.deepEqual(investigate('span', variant), { status: 'not-diagnosed', reason: 'unsupported-source' })
  }
})

function temporary(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-detective-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'detective')
  mkdirSync(dir)
  const path = join(dir, 'issue.json')
  const offline = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected network request'))
  t.after(() => assert.equal(offline.mock.callCount(), 0))
  return { root, dir, path }
}

const bug = { number: 73951, title: 'Probe inclusiveDays()', state: 'open', labels: ['enhancement', { name: ' BUG ' }] }

test('Omega uses offline Scout; private inputs, commands, links and paths never enter the report or metadata', async t => {
  const { root, dir, path } = temporary(t)
  const marker = join(root, 'executed')
  const input = JSON.stringify({ ...bug, title: `\x1b[31msecret $(touch ${marker}) inclusiveDays\n`,
    body: 'secret-body', html_url: 'untrusted-link', labels: [...bug.labels, 'secret-label'] })
  writeFileSync(path, input)
  const result = await runDetective(root)
  assert.equal(result.mode, 'local-demo')
  assert.equal(result.localId, 'local:demo')
  assert.equal(result.investigation.status, 'likely-cause')
  assert.equal(result.investigation.observations.sourceHash, hash(original))
  assert.equal(result.investigation.observations.expression, 'end - start')
  assert.deepEqual(result.localMetrics, { boundaryChecks: 3, mismatches: 3 })
  assert.deepEqual(readdirSync(root), ['detective'])
  const file = `${result.runId}.json`
  assert.deepEqual(readdirSync(dir).sort(), [file, 'issue.json'].sort())
  const metadata = readFileSync(join(dir, file), 'utf8')
  assert.deepEqual(JSON.parse(metadata), {
    mode: result.mode, localId: result.localId, runId: result.runId, localMetrics: result.localMetrics, status: 'likely-cause'
  })
  assert.equal(statSync(join(dir, file)).mode & 0o077, 0)
  const output = JSON.stringify(result) + metadata
  assert.doesNotMatch(output, /secret|touch|untrusted|github|https?:|\b73951\b/i)
  assert.ok(!output.includes(root))
  assert.equal(readFileSync(path, 'utf8'), input)
})

test('closed issues, PRs and non-bugs never reach investigation; body cannot supply a match', async t => {
  const { root, path } = temporary(t)
  for (const item of [{ ...bug, state: 'closed' }, { ...bug, pull_request: null },
    { ...bug, labels: ['enhancement', 'not-bug'] }, { ...bug, labels: [] }]) {
    writeFileSync(path, JSON.stringify(item))
    const result = await runDetective(root)
    assert.deepEqual(result.investigation, { status: 'not-diagnosed', reason: 'no-eligible-bug' })
    assert.deepEqual(result.localMetrics, { boundaryChecks: 0, mismatches: 0 })
  }
  writeFileSync(path, JSON.stringify({ ...bug, title: 'unrelatedName', body: bug.title }))
  assert.deepEqual((await runDetective(root)).investigation, { status: 'not-diagnosed', reason: 'unknown-function' })
})

test('missing, oversized, linked, malformed and Scout-invalid data fail closed with no raw diagnostics', async t => {
  const { root, path } = temporary(t)
  assert.deepEqual((await runDetective(root)).investigation, { status: 'not-diagnosed', reason: 'missing-input' })
  const invalid = { status: 'not-diagnosed', reason: 'invalid-input' }
  for (const data of ['', '{private', 'null', '[]', JSON.stringify({ ...bug, body: 'x'.repeat(16384) }),
    JSON.stringify({ ...bug, title: 'x'.repeat(161) }), JSON.stringify({ ...bug, labels: [null] }),
    JSON.stringify({ ...bug, number: 0 }), JSON.stringify({ ...bug, state: 'unknown' }),
    JSON.stringify({ ...bug, body: {} }), Buffer.from([0xff])]) {
    writeFileSync(path, data)
    assert.deepEqual((await runDetective(root)).investigation, invalid)
  }
  rmSync(path)
  const target = join(root, 'elsewhere')
  writeFileSync(target, JSON.stringify(bug))
  symlinkSync(target, path)
  assert.deepEqual((await runDetective(root)).investigation, invalid)
})
