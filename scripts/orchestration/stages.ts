import { randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { runDetective, selectBug, type LocalCandidate } from '../detective/index.ts'
import { inspectEvidence } from '../guardian/evidence.ts'
import { runGuardian } from '../guardian/index.ts'
import { atomic, directory, ensure, hash, read, runPath, uuid } from '../omega-tirion/storage.ts'
import { fixtureCase, proposedCase, reproduceDiagnosis, type Diagnosis, type DispatchIntent } from '../reproducer/index.ts'
import { loadHandoff, omegaId, timestamp } from '../surgeon/handoff.ts'
import { runSurgeon } from '../surgeon/index.ts'

export const stages = ['scout', 'detective', 'reproducer', 'surgeon', 'guardian'] as const
export type Stage = typeof stages[number]
type Link = { runId: string, receiptHash: string }
type Tested = Link & { testHash: string }
export type Evidence = {
  scout?: Link & LocalCandidate
  detective?: Link & Diagnosis
  reproducer?: Tested
  surgeon?: Tested
  guardian?: Tested
}

function receipt(data: string, dir: string, stage: Stage, runId: string) {
  ensure(typeof runId === 'string' && uuid.test(runId))
  if (stage === 'scout') return read(join(dir, 'scout.json'), 1024)
  const base = directory(join(data, stage))
  if (stage === 'detective') return read(join(base, `${runId}.json`), 1024)
  const child = runPath(base, runId)
  if (stage === 'guardian') ensure(same(readdirSync(child), ['receipt.json']))
  return read(join(child, 'receipt.json'), 8192)
}

// Only sanitized, successful links may become Omega tool outputs. Keep negative outcomes terminal.
export class StageStop extends Error {
  status: 'not-diagnosed' | 'failed'
  child: Link
  constructor(status: StageStop['status'], child: Link) {
    super(status)
    this.status = status
    this.child = child
  }
}

export async function perform(data: string, dir: string, stage: Stage, evidence: Evidence, signal: AbortSignal,
  intent: DispatchIntent) {
  signal.throwIfAborted()
  function link(runId: string) {
    return { runId, receiptHash: hash(receipt(data, dir, stage, runId)) }
  }
  if (stage === 'scout') {
    const selection = await selectBug(data, signal)
    const runId = randomUUID()
    atomic(join(dir, 'scout.json'), JSON.stringify({ runId, ...selection }) + '\n')
    const child = link(runId)
    if ('status' in selection) throw new StageStop('not-diagnosed', child)
    return evidence.scout = { ...child, ...selection }
  }
  if (stage === 'detective') {
    ensure(evidence.scout)
    const result = await runDetective(data, evidence.scout)
    const child = link(result.runId)
    if (result.investigation.status !== 'likely-cause') throw new StageStop('not-diagnosed', child)
    return evidence.detective = { ...child, proposal: proposedCase(result.investigation) }
  }
  if (stage === 'reproducer') {
    ensure(evidence.detective)
    const result = await reproduceDiagnosis(data, evidence.detective, signal, intent)
    const child = link(result.runId)
    if (result.status !== 'reproduced') throw new StageStop('failed', child)
    return evidence.reproducer = { ...child, testHash: result.testHash }
  }
  if (stage === 'surgeon') {
    ensure(evidence.reproducer)
    const result = await runSurgeon(data, evidence.reproducer.runId, signal, intent)
    const child = link(result.runId)
    if (result.status !== 'fixed') throw new StageStop('failed', child)
    return evidence.surgeon = { ...child, testHash: result.testHash }
  }
  ensure(evidence.surgeon)
  const result = await runGuardian(data, evidence.surgeon.runId, signal)
  const child = link(result.runId)
  if (result.status !== 'local_verified') throw new StageStop('failed', child)
  return evidence.guardian = { ...child, testHash: result.testHash }
}

// Validate every ancestor, not just the last child or its claimed hashes. No issue access on restore.
export function restore(data: string, dir: string, evidence: Evidence) {
  const keys = Object.keys(evidence)
  ensure(same(keys, stages.slice(0, keys.length)))
  const seen = new Set<string>()
  function verify(stage: Stage, link: Link, fields: object) {
    const { runId } = link
    const raw = receipt(data, dir, stage, runId)
    ensure(!seen.has(runId) && same(link, { runId, receiptHash: hash(raw), ...fields }))
    seen.add(runId)
    return raw
  }
  const { scout, detective, reproducer, surgeon, guardian } = evidence
  ensure(Object.values(evidence).every(value => value && typeof value === 'object'))
  if (!scout) return
  const candidate = { localId: 'local:demo', matchesFixture: scout.matchesFixture }
  ensure(typeof scout.matchesFixture === 'boolean' && verify('scout', scout, candidate) ===
    JSON.stringify({ runId: scout.runId, ...candidate }) + '\n')
  if (!detective) return
  const metadata = verify('detective', detective, { proposal: fixtureCase })
  ensure(scout.matchesFixture && metadata === JSON.stringify({ mode: 'local-demo', localId: 'local:demo',
    runId: detective.runId, localMetrics: { boundaryChecks: 3, mismatches: 3 }, status: 'likely-cause' }) + '\n')
  if (!reproducer) return
  const red = loadHandoff(data, reproducer.runId)
  const { testHash } = red
  verify('reproducer', reproducer, { testHash })
  ensure(red.detectiveRunId === detective.runId && same(red.proposal, detective.proposal) &&
    red.receiptHash === reproducer.receiptHash && Date.parse(red.finishedAt) <= Date.now())
  if (!surgeon) return
  const fixed = JSON.parse(verify('surgeon', surgeon, { testHash }))
  const { identity } = inspectEvidence(data, surgeon.runId)
  ensure(identity.reproducerRunId === reproducer.runId && identity.reproducerReceiptHash === red.receiptHash &&
    identity.surgeonReceiptHash === surgeon.receiptHash && identity.testHash === testHash)
  if (!guardian) return
  const raw = verify('guardian', guardian, { testHash })
  const r = JSON.parse(raw)
  const { startedAt, finishedAt, durationMs, processId } = r
  ensure(raw === JSON.stringify(r) + '\n' && timestamp(startedAt) && timestamp(finishedAt) &&
    fixed.finishedAt <= startedAt && startedAt <= finishedAt && Date.parse(finishedAt) <= Date.now() &&
    durationMs === Date.parse(finishedAt) - Date.parse(startedAt) && omegaId(processId, 'agent_process_') &&
    processId !== fixed.processId && processId !== red.processId)
  const before = { exitCode: 1, tests: 1, passed: 0, failed: 1, skipped: 0, outcome: 'assertion: expected 1, actual 0', rangeChecks: 0 }
  const after = { exitCode: 0, tests: 1, passed: 1, failed: 0, skipped: 0, outcome: 'pass', rangeChecks: 9 }
  ensure(same(r, { mode: 'local-demo', runId: guardian.runId, surgeonRunId: surgeon.runId, startedAt, finishedAt,
    durationMs, status: 'local_verified', orchestratorExitCode: 0, ...identity, processId, before, after }))
  return { before, after, ...identity }
}
