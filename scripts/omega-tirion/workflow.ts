import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Fields, Journal, Stage } from './evidence.ts'
import { ensure, saveArtifact } from './storage.ts'
import { hash, original, patch, regression, restore, runRegression, snapshot, source, validateFix, validateTest, verifyRange } from './fixture.ts'
import type { TirionWorker } from './worker.ts'

const testPrompt = `Write ONLY days.test.ts, a regression test for inclusiveDays in days.ts.
The contract counts both endpoints for integer start <= end. Reproduce the same-day bug.
The fixture is deliberately broken; do not edit days.ts. The supervisor runs all tests.
Use exactly three imports: default test from node:test, default assert from node:assert/strict,
and named inclusiveDays from ./days.ts. Use test('same day', () => { ... }) with exactly one
assert.equal(actual, expected) call. Call inclusiveDays with two equal single-digit positive
integer literals as actual, and the correct numeric literal as expected. No comments, other
statements or files. Use file tools only; do not run commands.`

const fixPrompt = `Fix inclusiveDays in days.ts so it counts both endpoints for all integer start <= end.
Edit ONLY the return expression, using start, end, +, -, parentheses and single-digit constants as needed.
Do not touch days.test.ts or create files. No comments. Use file tools only; the supervisor runs tests.`

export function stageExecutor(parent: string, worker: TirionWorker, journal: Journal, signal: AbortSignal) {
  const dir = journal.directory
  return async (stage: Stage): Promise<Fields> => {
    signal.throwIfAborted()
    const files = restore(dir, journal.state)
    const root = mkdtempSync(join(parent, 'fixture-'))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text, { flag: 'wx' })
    const unchanged = () => isDeepStrictEqual(snapshot(root), files)
    ensure(unchanged(), 'Fixture restoration failed')
    const save = (name: string, content: string) => saveArtifact(join(dir, name), content)
    switch (stage) {
      case 'connectivity': {
        const challenge = randomUUID()
        return worker.run(root, `Connectivity check. Reply with exactly this string, no quotes or formatting: ${challenge}`,
          unchanged, challenge)
      }
      case 'fixture':
        save('original.ts', original)
        return { sourceHash: hash(original) }
      case 'generate-test': {
        const receipt = await worker.run(root, testPrompt, unchanged)
        const after = snapshot(root)
        const test = after[regression]
        ensure(after[source] === original && test, 'Expected a test-only change')
        validateTest(test)
        save(regression, test)
        save('test.diff', patch(regression, '', test))
        return { ...receipt, testHash: hash(test) }
      }
      case 'fix': {
        const receipt = await worker.run(root, fixPrompt, unchanged)
        const after = snapshot(root)
        const fixed = after[source]
        ensure(after[regression] === files[regression] && fixed, 'Expected an implementation-only change')
        validateFix(fixed)
        save('fixed.ts', fixed)
        save('fix.diff', patch(source, original, fixed))
        return { ...receipt, sourceHash: hash(fixed), testHash: hash(files[regression]) }
      }
      case 'red':
      case 'green': {
        const result = runRegression(root)
        journal.event('test.finished', result)
        ensure(result.outcome !== 'invalid' && (stage === 'green') === (result.outcome === 'pass'),
          `Unexpected ${stage} regression result`)
        if (stage === 'green') verifyRange(root)
        ensure(unchanged(), 'Test execution altered the fixture')
        return { ...result, sourceHash: hash(files[source]), testHash: hash(files[regression]), rangeChecks: stage === 'green' ? 3 : 0 }
      }
    }
  }
}
