// Proposed read-only dashboard API v1. Only sanitized summaries cross this boundary.
export const agentOrder = ['scout', 'detective', 'reproducer', 'surgeon', 'guardian'] as const
export type Agent = (typeof agentOrder)[number]
export type Stage = {
  agent: Agent
  status: 'waiting' | 'running' | 'passed' | 'failed' | 'review'
  durationMs: number | null
  tirionCalls: number
}
export type DashboardRun = {
  id: string
  issueNumber: number | null
  draftNumber: number | null
  startedAt: string
  finishedAt: string | null
  status: 'running' | 'review' | 'local_verified' | 'remote_verified' | 'failed'
  stages: Stage[]
  tests: { passed: number; failed: number; skipped: number } | null
  sonar: 'unverified' | 'pending' | 'passed' | 'failed' | 'stale'
  events: { at: string; kind: 'started' | 'checkpoint' | 'interrupted' | 'resumed' | 'review' | 'finished'; agent?: Agent }[]
  action: 'review_patch' | 'review_draft' | 'investigate' | null
}
export type DashboardSnapshot = {
  version: 1
  source: 'sample' | 'live'
  generatedAt: string
  runs: DashboardRun[]
}
