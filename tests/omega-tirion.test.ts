import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { original, patch, regression, runRegression, snapshot, source, validateFix, validateTest, verifyRange } from '../scripts/omega-tirion/fixture.ts'
import { diagnose } from '../scripts/omega-tirion/worker.ts'

const testCode = `import test from 'node:test'
import assert from 'node:assert/strict'
import { inclusiveDays } from './days.ts'
test('same day', () => { assert.equal(inclusiveDays(2, 2), 1) })
`

// Local verifier unit tests only. No worker, model response or demo evidence is produced here.
test('only the intended assertion counts as red, and a constant answer fails independent checks', t => {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-verify-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, regression), testCode)
  assert.equal(runRegression(root).outcome, 'invalid') // missing import
  writeFileSync(join(root, source), original)
  assert.equal(runRegression(root).outcome, 'assertion: expected 1, actual 0')
  writeFileSync(join(root, source), original.replace('end - start', '1'))
  assert.equal(runRegression(root).outcome, 'pass')
  assert.throws(() => verifyRange(root), /range checks/)
  writeFileSync(join(root, regression), testCode.replace('test(', 'test.skip('))
  assert.equal(runRegression(root).outcome, 'invalid')
})

test('fixture refuses unexpected files and symbolic links', t => {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-snapshot-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  symlinkSync('absent', join(root, source))
  assert.throws(() => snapshot(root), /Unexpected fixture/)
  rmSync(join(root, source))
  writeFileSync(join(root, 'extra'), '')
  assert.throws(() => snapshot(root), /Unexpected fixture/)
})

test('untrusted code and free text are rejected before execution or diff export', () => {
  validateTest(testCode)
  assert.throws(() => validateTest(testCode + 'process.exit(0)'))
  assert.throws(() => validateTest(testCode.replace('same day', 'untrusted content')))
  assert.throws(() => validateFix(original))
  assert.throws(() => validateFix(original.replace('end - start', 'process.env')))
  assert.match(patch(source, 'a\n', 'b\n'), /@@ -1,1 \+1,1 @@\n-a\n\+b\n$/)
})

test('regression accepts optional semicolons but rejects extra trailing statements', () => {
  const end = (suffix: string) => testCode.replace('1) })', '1)' + suffix)
  validateTest(end(' \n ; \n } );'))
  validateTest(end(' \n } )'))
  assert.throws(() => validateTest(end(';; })')))
  assert.throws(() => validateTest(end(' '.repeat(1500) + 'extra() })')))
})

test('patch counts empty files as zero lines without a newline marker', () => {
  assert.equal(patch(source, '', ''), '--- /dev/null\n+++ b/days.ts\n@@ -0,0 +1,0 @@\n')
  assert.equal(patch(source, '', 'a\n'), '--- /dev/null\n+++ b/days.ts\n@@ -0,0 +1,1 @@\n+a\n')
  assert.equal(patch(source, 'a\n', ''), '--- a/days.ts\n+++ b/days.ts\n@@ -1,1 +1,0 @@\n-a\n')
})

test('patch preserves consecutive blank lines without adding a phantom final line', () => {
  assert.equal(patch(source, 'a\n\n\nb\n', '\n\n'),
    '--- a/days.ts\n+++ b/days.ts\n@@ -1,4 +1,2 @@\n-a\n-\n-\n-b\n+\n+\n')
})

test('patch marks missing trailing newlines independently on either side', () => {
  const header = '--- a/days.ts\n+++ b/days.ts\n@@ -1,1 +1,1 @@\n'
  const marker = '\\ No newline at end of file\n'
  assert.equal(patch(source, 'a', 'b\n'), `${header}-a\n${marker}+b\n`)
  assert.equal(patch(source, 'a\n', 'b'), `${header}-a\n+b\n${marker}`)
  assert.equal(patch(source, 'a', 'b'), `${header}-a\n${marker}+b\n${marker}`)
})

test('diagnostics classify failures without forwarding raw CLI text', () => {
  assert.equal(diagnose('401 unauthorized: sensitive detail'), 'Tirion provider rejected authentication')
  assert.equal(diagnose('connection_lost'), 'Tirion lost provider connection')
  assert.doesNotMatch(diagnose('unknown private text'), /private/)
})
