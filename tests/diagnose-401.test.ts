import test from 'node:test'
import assert from 'node:assert/strict'
import { diagnose } from '../scripts/omega-tirion/worker.ts'

test('diagnostic boundary', () => {
  assert.equal(diagnose('build 1401'), 'Tirion did not return a successful model result')
})
