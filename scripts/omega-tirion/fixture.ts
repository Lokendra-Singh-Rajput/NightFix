import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { State } from './evidence.ts'
import { DemoFailure, ensure, hash, read } from './storage.ts'
export { hash }

export const source = 'days.ts'
export const regression = 'days.test.ts'
export const original = `export function inclusiveDays(start: number, end: number): number {
  return end - start
}
`

// The durable copies never enter Tirion's writable workspace. Reconstruct only from verified versions.
export function restore(dir: string, state: State) {
  const results = state.results
  const files: Record<string, string> = {}
  if (results.fixture) {
    files[source] = read(join(dir, 'original.ts'), 2048)
    ensure(files[source] === original && results.fixture.sourceHash === hash(original), 'Invalid original fixture')
  }
  const generated = results['generate-test']
  if (generated) {
    const test = read(join(dir, regression), 2048)
    validateTest(test)
    ensure(hash(test) === generated.testHash, 'Regression test hash mismatch')
    ensure(read(join(dir, 'test.diff')) === patch(regression, '', test), 'Test diff mismatch')
    files[regression] = test
  }
  if (results.fix) {
    const fixed = read(join(dir, 'fixed.ts'), 2048)
    validateFix(fixed)
    ensure(hash(fixed) === results.fix.sourceHash && results.fix.testHash === generated?.testHash, 'Fix hash mismatch')
    ensure(read(join(dir, 'fix.diff')) === patch(source, original, fixed), 'Fix diff mismatch')
    files[source] = fixed
  }
  for (const stage of ['red', 'green'] as const) {
    const result = results[stage]
    if (!result) continue
    const red = stage === 'red'
    ensure(result.testHash === generated?.testHash && result.sourceHash === hash(red ? original : files[source]))
    ensure(result.tests === 1 && result.skipped === 0 && result.exitCode === Number(red) &&
      result.failed === Number(red) && result.passed === Number(!red) && result.rangeChecks === (red ? 0 : 3) &&
      result.outcome === (red ? 'assertion: expected 1, actual 0' : 'pass'), 'Invalid test receipt')
  }
  return files
}

export function snapshot(root: string) {
  ensure(lstatSync(root).isDirectory(), 'Unexpected fixture root or link')
  const files: Record<string, string> = {}
  for (const name of readdirSync(root)) {
    const path = join(root, name)
    const stat = lstatSync(path)
    if (![source, regression].includes(name) || !stat.isFile() || stat.nlink !== 1 || stat.size > 2048) {
      throw new DemoFailure('Unexpected fixture entry, link or size')
    }
    files[name] = readFileSync(path, 'utf8')
  }
  return files
}

// Accept only this tiny fixture language before executing or publishing any model-authored bytes.
// Fixed imports, one numeric assertion, a single pure arithmetic expression. No free text or comments.
export function validateTest(text: string, requested?: { start: number, end: number, expected: number }) {
  // Consume whole import statements once each. Never strip whitespace inside module names or identifiers.
  const imports = [
    /^import\s+test\s+from\s*(['"])node:test\1[ \t]*(?:;|[\r\n])/,
    /^import\s+assert\s+from\s*(['"])node:assert\/strict\1[ \t]*(?:;|[\r\n])/,
    /^import\s*\{\s*inclusiveDays\s*\}\s*from\s*(['"])\.\/days\.ts\1[ \t]*(?:;|[\r\n])/
  ]
  const invalid = 'Unexpected regression test structure'
  ensure(!/[^\x20-\x7e\t\r\n]/.test(text), invalid)
  let body = text.trim()
  while (imports.length) {
    const index = imports.findIndex(pattern => pattern.test(body))
    ensure(index !== -1, invalid)
    body = body.replace(imports.splice(index, 1)[0], '').trimStart()
  }
  const header = /^test\s*\(\s*(['"])(same[ \t]*day)\1\s*,\s*\(\s*\)\s*=>\s*\{\s*/.exec(body)
  ensure(header && (!requested || header[2] === 'same day'), invalid)
  const assertion = /^assert\s*\.\s*(?:strictEqual|equal)\s*\(\s*inclusiveDays\s*\(\s*([1-9])\s*,\s*([1-9])\s*\)\s*,\s*(1)\s*\)/
  const call = assertion.exec(body.slice(header[0].length))
  ensure(call && call[1] === call[2], invalid)
  const tail = body.slice(header[0].length + call[0].length).trimStart()
  ensure(/^(?:;\s*)?\}\s*\)\s*;?$/.test(tail), invalid)
  if (requested) {
    const [start, end, expected] = call.slice(1).map(Number)
    ensure(start === requested.start && end === requested.end && expected === requested.expected,
      'Regression does not match the proposed case')
  }
}

export function validateFix(text: string) {
  const compact = text.replace(/[ \t\r\n]/g, '')
  if (text === original || !/^exportfunctioninclusiveDays\(start:number,end:number\):number\{return(?:start|end|[()+\-01]){1,30};?\}$/.test(compact)) {
    throw new DemoFailure('Missing change or unexpected implementation structure')
  }
}

// One whole-file hunk per tiny file. Paths are constants, never host paths.
export function patch(name: string, before: string, after: string) {
  function lines(text: string, prefix: string) {
    if (!text) return { count: 0, body: '' }
    const rows = text.split('\n')
    const terminated = text.endsWith('\n')
    if (terminated) rows.pop() // Only the final separator produces a non-line.
    const body = rows.map(row => prefix + row + '\n').join('')
    return { count: rows.length, body: terminated ? body : body + '\\ No newline at end of file\n' }
  }
  const a = lines(before, '-')
  const b = lines(after, '+')
  return `--- ${before ? 'a/' + name : '/dev/null'}\n+++ b/${name}\n@@ -${before ? 1 : 0},${a.count} +1,${b.count} @@\n${a.body}${b.body}`
}

function node(root: string, args: string[]) {
  const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=.', ...args], {
    cwd: root, env: {}, shell: false, encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024
  })
  if (result.error || result.signal || result.status === null) throw new DemoFailure('Fixture execution interrupted or exceeded limits')
  return result
}

export function runRegression(root: string) {
  const { stdout, status } = node(root, ['--test', '--test-isolation=none', '--test-reporter=tap', regression])
  const count = (field: string) => Number(stdout.match(new RegExp(`^# ${field} (\\d+)$`, 'm'))?.[1] ?? -1)
  const assertion = /^ +code: 'ERR_ASSERTION'$/m.test(stdout) && /^ +expected: 1$/m.test(stdout) && /^ +actual: 0$/m.test(stdout)
  const one = count('tests') === 1 && ['skipped', 'cancelled', 'todo'].every(key => count(key) === 0)
  const passed = one && status === 0 && count('pass') === 1 && count('fail') === 0
  const failed = one && status === 1 && count('pass') === 0 && count('fail') === 1 && assertion
  return { exitCode: status, tests: count('tests'), passed: count('pass'), failed: count('fail'),
    skipped: count('skipped'), outcome: passed ? 'pass' : failed ? 'assertion: expected 1, actual 0' : 'invalid' }
}

export function verifyGuardianBoundaries(root: string) {
  const result = node(root, ['--input-type=module', '--eval', `
    import { inclusiveDays } from './days.ts'
    import assert from 'node:assert/strict'
    assert.equal(inclusiveDays(0, 0), 1)
    assert.equal(inclusiveDays(-5, -5), 1)
    assert.equal(inclusiveDays(-4, -2), 3)
    assert.equal(inclusiveDays(-1, 0), 2)
    assert.equal(inclusiveDays(0, 3), 4)
    assert.equal(inclusiveDays(-3, 2), 6)
  `])
  ensure(result.status === 0, 'Guardian boundary checks failed')
}

export function verifyRange(root: string) {
  // Reject constant answers and off-by-one changes that only satisfy the generated example.
  const result = node(root, ['--input-type=module', '--eval', `
    import { inclusiveDays } from './days.ts'
    import assert from 'node:assert/strict'
    assert.equal(inclusiveDays(1, 1), 1)
    assert.equal(inclusiveDays(3, 6), 4)
    assert.equal(inclusiveDays(10, 11), 2)
  `])
  if (result.status !== 0) throw new DemoFailure('Independent inclusive range checks failed')
}
