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

test('diagnostics classify failures without forwarding raw CLI text', () => {
  assert.equal(diagnose('401 unauthorized: sensitive detail'), 'Tirion provider rejected authentication')
  assert.equal(diagnose('connection_lost'), 'Tirion lost provider connection')
  assert.doesNotMatch(diagnose('unknown private text'), /private/)
})
