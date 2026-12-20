import { mkdirSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { FileOmegaDurableTaskJournalStore } from '@future-agi/omega-core'
import { atomic, directory, ensure, hash, read, runPath, uuid } from '../../omega-tirion/storage.ts'
import { omegaId } from '../../surgeon/handoff.ts'
import { checkJournal, type graph, type WorkflowState } from '../state.ts'
import { originalSource, type Pin } from './checkout.ts'
import { diagnostic } from './diagnostic.ts'
import { inputHash, validateDeferred, type Denial, type Retry } from './quota.ts'
import { restore } from './stages.ts'

// The original preview is sealed at the last successful checkpoint, with
// one terminal failed native claim. A denial never becomes a tool success.
export async function deferred(repo: string, dir: string, state: WorkflowState, target: Pin, binding: string,
  workflow: typeof graph, creating?: Denial, retry?: Retry) {
  const path = join(dir, 'deferred.json')
  const raw = creating ? undefined : read(path, 2048)
  const denial: Denial = creating ?? JSON.parse(raw!).denial
  const { role, dispatchId, sessionId, reset, inputsHash, requestHash } = denial
  ensure(same(denial, { role, dispatchId, sessionId, reset, inputsHash, requestHash }) && omegaId(sessionId, 'subagent_session_') &&
    typeof dispatchId === 'string' && uuid.test(dispatchId) && 'mode' in target.issue && /^[a-f0-9]{64}$/.test(binding))
  await checkJournal(dir, state, new FileOmegaDurableTaskJournalStore(join(dir, 'tools.jsonl')), workflow, { denied: denial })
  const evidence = restore(repo, dir, state.evidence)
  ensure(same(evidence.target, target) && state.timeline.at(-1)?.type === 'dispatch' &&
    typeof target.issue.caseId !== 'number' && requestHash === hash(diagnostic.task(target.issue.caseId, role)) &&
    inputsHash === inputHash(diagnostic.excerpt(originalSource(repo, target)), evidence.test))
  const files = state.completed.map(name => `${name}.json`)
  if (evidence.test) files.push('regression.test.ts')
  const expected = ['omega', 'state.json', 'tools.jsonl', ...files]
  if (!creating) expected.push('deferred.json')
  if (retry) expected.push('retry')
  const entries = new Set(readdirSync(directory(dir)))
  ensure(entries.size === expected.length && expected.every(name => entries.has(name)))
  const receipt = JSON.stringify({ code: 'quota_denied', binding, denial, previewId: state.runId,
    checkpointId: state.checkpoint!.id, stateHash: hash(read(join(dir, 'state.json'))), journalHash: state.journalHash,
    pinHash: hash(JSON.stringify(target)), parent: state.evidence[state.completed.at(-1)!]!.receiptHash }) + '\n'
  const link = { role, reset, receiptHash: hash(receipt) }
  validateDeferred(link)
  if (creating) atomic(path, receipt)
  else ensure(raw === receipt)
  if (retry) ensure(same(retry.denial, link))
  return { link, files, denial }
}

export function retryPath(dir: string) { return runPath(join(dir, 'retry'), basename(dir)) }

// Preserve the preview ID (also the receipt-chain seed) and the exact Omega
// checkpoint. Only the new native journal gets a fresh task ID and suffix.
export function fork<T extends WorkflowState>(dir: string, prior: T, files: string[], retry: Retry) {
  ensure(uuid.test(retry.attemptId) && !prior.timeline.some(e => e.childId === retry.attemptId))
  mkdirSync(join(dir, 'retry'), { mode: 0o700 })
  const dest = join(dir, 'retry', prior.runId)
  mkdirSync(dest, { mode: 0o700 })
  for (const file of files) atomic(join(dest, file), read(join(dir, file), 4096))
  atomic(join(dest, 'attempt.json'), attemptLink(prior, retry))
  atomic(join(dest, 'tools.jsonl'), '')
  return { ...prior, timeline: prior.timeline.slice(0, -1), journalHash: hash('') }
}

function attemptLink(prior: WorkflowState, retry: Retry) {
  return JSON.stringify({ ...retry, resumedFrom: prior.workflowRunId, checkpointId: prior.checkpoint!.id }) + '\n'
}

export function validateFork(dir: string, prior: WorkflowState, state: WorkflowState, retry: Retry, denial: Denial) {
  ensure(read(join(dir, 'attempt.json'), 1024) === attemptLink(prior, retry) &&
    same(state.timeline.slice(0, prior.timeline.length - 1), prior.timeline.slice(0, -1)) &&
    state.timeline[prior.timeline.length - 1]?.type === 'resumed' && state.workflowRunId !== prior.workflowRunId &&
    state.checkpoint?.state.toolJournalRunId === prior.checkpoint!.state.toolJournalRunId &&
    state.evidence[denial.role] && !state.timeline.some(e => e.childId === denial.dispatchId))
  for (const stage of prior.completed) ensure(same(state.evidence[stage], prior.evidence[stage]))
  const worker = JSON.parse(read(join(dir, denial.role + '.json'), 4096)).worker
  ensure(worker.sessionId !== denial.sessionId)
}
