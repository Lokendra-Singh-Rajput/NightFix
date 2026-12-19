// Fictional display data only. Never submit as run evidence or link to real PRs.
import { agentOrder, type DashboardSnapshot } from './contract.ts'

export const sampleSnapshot: DashboardSnapshot = {
  version: 1,
  source: 'sample',
  generatedAt: '2026-12-20T01:10:00Z',
  runs: [{
    id: 'sample-review', issueNumber: null, draftNumber: null,
    startedAt: '2026-12-20T01:07:00Z', finishedAt: '2026-12-20T01:08:00Z',
    status: 'review', sonar: 'unverified', action: 'investigate',
    stages: agentOrder.map((agent, i) => ({
      agent, status: i < 2 ? 'passed' : i === 2 ? 'review' : 'waiting',
      durationMs: [1000, 9000, 50000][i] ?? null, tirionCalls: i === 1 || i === 2 ? 1 : 0
    })),
    tests: null,
    events: [
      { at: '2026-12-20T01:07:00Z', kind: 'started' },
      { at: '2026-12-20T01:08:00Z', kind: 'review', agent: 'reproducer' }
    ]
  }, {
    id: 'sample-recovered', issueNumber: null, draftNumber: null,
    startedAt: '2026-12-20T01:00:00Z', finishedAt: '2026-12-20T01:04:00Z',
    status: 'local_verified', sonar: 'unverified', action: 'review_patch',
    stages: agentOrder.map((agent, i) => ({
      agent, status: 'passed', durationMs: [1000, 9000, 20000, 30000, 120000][i],
      tirionCalls: i > 0 && i < 4 ? 1 : 0
    })),
    tests: { passed: 18, failed: 0, skipped: 0 },
    events: [
      { at: '2026-12-20T01:00:00Z', kind: 'started' },
      { at: '2026-12-20T01:00:30Z', kind: 'checkpoint', agent: 'reproducer' },
      { at: '2026-12-20T01:00:30Z', kind: 'interrupted' },
      { at: '2026-12-20T01:01:30Z', kind: 'resumed', agent: 'surgeon' },
      { at: '2026-12-20T01:04:00Z', kind: 'finished', agent: 'guardian' }
    ]
  }]
}
