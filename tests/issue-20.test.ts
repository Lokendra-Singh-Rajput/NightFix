import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gate } from '../scripts/guardian/pr.ts'

test('gate accepts a passing stacked PR when SonarCloud target matches the GitHub destination', () => {
  const expected = {
    sha: '2e0c4a0' + '0'.repeat(33),
    branch: 'feature/issue-repair',
    base: 'feature/overnight-evidence',
  }
  const analysis = {
    pullRequests: [{
      key: '19',
      branch: expected.branch,
      base: 'main',
      target: expected.base,
      commit: { sha: expected.sha },
      status: { qualityGateStatus: 'OK' },
    }],
  }

  let quality: string | undefined
  assert.doesNotThrow(() => {
    quality = gate(analysis, 19, expected).quality
  })
  assert.strictEqual(quality, 'OK')
})
