import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { investigate } from '../detective/investigate.ts'
import { hash, original, regression, validateTest } from '../omega-tirion/fixture.ts'
import { directory, ensure, read, runPath, uuid } from '../omega-tirion/storage.ts'
import { proposedCase } from '../reproducer/index.ts'

export function omegaId(value: unknown, prefix: 'agent_process_' | 'subagent_session_') {
  return typeof value === 'string' && value.startsWith(prefix) && uuid.test(value.slice(prefix.length))
}

export function timestamp(value: unknown) {
  return typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
}

// Only the CLI UUID selects a directory. Never resolve even the Detective ID in the receipt.
export function loadHandoff(dataDir: string, runId: string) {
  const dir = runPath(join(directory(dataDir), 'reproducer'), runId)
  ensure(isDeepStrictEqual(readdirSync(dir).sort(), [regression, 'receipt.json']), 'Incomplete or unexpected Reproducer artifacts')
  const raw = read(join(dir, 'receipt.json'), 8192)
  const receipt = JSON.parse(raw)
  // Reproducer emits compact JSON. Reject ambiguous duplicate keys and lossy numeric encodings.
  ensure(receipt && typeof receipt === 'object' && JSON.stringify(receipt) === raw.trim(), 'Invalid Reproducer receipt')
  const { detectiveRunId, processId, sessionId, modelSteps, startedAt, finishedAt } = receipt
  ensure(typeof detectiveRunId === 'string' && uuid.test(detectiveRunId) && detectiveRunId !== runId &&
    omegaId(processId, 'agent_process_') && omegaId(sessionId, 'subagent_session_') &&
    Number.isSafeInteger(modelSteps) && modelSteps > 0 && timestamp(startedAt) && timestamp(finishedAt) &&
    startedAt <= finishedAt, 'Invalid Reproducer metadata')

  // Re-derive the proposal from trusted code, not the issue or the claimed numbers.
  const proposal = proposedCase(investigate('inclusiveDays', original))
  const test = read(join(dir, regression), 2048)
  validateTest(test, proposal)
  const testHash = hash(test)
  ensure(isDeepStrictEqual(receipt, {
    mode: 'local-demo', runId, startedAt, finishedAt, detectiveRunId, processId, sessionId, modelSteps,
    sourceHash: hash(original), proposal, testHash, status: 'reproduced', orchestratorExitCode: 0,
    testExitCode: 1, tests: 1, passed: 0, failed: 1, skipped: 0, outcome: 'assertion: expected 1, actual 0'
  }), 'Unverified or unsupported Reproducer handoff')
  return { test, proposal, testHash, receiptHash: hash(raw), finishedAt, detectiveRunId, processId, sessionId }
}
