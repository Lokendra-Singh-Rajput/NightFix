import { existsSync, lstatSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { defineWorkflow, FileOmegaDurableTaskJournalStore, toolStep } from '@future-agi/omega-core'
import { defineHarness } from '@future-agi/omega-sdk'
import { allocate, atomic, directory, ensure, hash, read, runPath } from '../../omega-tirion/storage.ts'
import { repository } from '../../scout/github.ts'
import { drive } from '../index.ts'
import { stages, StageStop, type Stage } from '../stages.ts'
import { checkJournal, initial, save, validateCheckpoint, type WorkflowState } from '../state.ts'
import { checkout, diagnose, local, restorePin, stage, type Pin } from './checkout.ts'
import { diagnostic } from './diagnostic.ts'
import { deferred, fork, retryPath, validateFork } from './deferred.ts'
import type { Observation, Retry } from './quota.ts'
import { sourceHash, testsHash } from './contract.ts'
import { positive } from './scout.ts'
import { current, performer, restore, scout } from './stages.ts'

const graph = defineWorkflow({ id: 'nightfix-github-4b', name: 'NightFix GitHub',
  steps: stages.map(name => toolStep(name, name, { arguments: {} })) }).workflow

const generalized = defineWorkflow({ id: 'nightfix-diagnostic-4c', name: 'NightFix diagnostic',
  steps: stages.map(name => toolStep(name, name, { arguments: {} })) }).workflow

type State = WorkflowState & { requested: number | null | Pin }
export type Request = { example: string, base: string } | { issue: number }
function versioned(value: State['requested']): value is Pin { return value !== null && typeof value === 'object' }
export type Context = { repo: string, data: string, transport: typeof fetch }

export async function prepare({ repo, transport }: Context, request: Request, signal: AbortSignal) {
  ensure(process.version === 'v25.5.0')
  const target = 'example' in request
    ? local(repo, { mode: 'local', caseId: diagnostic.parse(request.example) }, request.base)
    : await scout(repo, request.issue, transport, signal, true)
  ensure(target, 'Untrusted or ineligible issue')
  checkout(repo, target, root => diagnose(root, target.issue.caseId))
  return target
}

function create(dir: string, requested: State['requested']): State {
  const state = initial(dir)
  if (versioned(requested)) {
    ensure(typeof requested.issue.caseId !== 'number')
    return { ...state, versions: { ...state.versions, schema: 2, sourceHash: hash('diagnose:v2:' + sourceHash + testsHash) }, requested }
  }
  if (requested !== null) positive(requested)
  return { ...state, versions: { ...state.versions, sourceHash: hash(sourceHash + testsHash) }, requested }
}

function snapshot(dir: string) {
  const raw = read(join(dir, 'state.json'))
  const { checksum, ...state } = JSON.parse(raw)
  const expected = create(dir, state.requested)
  ensure(checksum === hash(JSON.stringify(state)) && raw === JSON.stringify({ ...state, checksum }) + '\n')
  const requiredKeys = [...Object.keys(expected), 'checkpoint', 'workflowRunId']
  ensure(state.runId === basename(dir) && same(state.versions, expected.versions) &&
    Object.keys(state).length === requiredKeys.length && requiredKeys.every(key => Object.hasOwn(state, key)))
  return state as State
}

async function load(repo: string, dir: string, status: 'running' | 'local_verified' | 'review', suffix?: { taskId: string, prefix: number }) {
  const state = snapshot(dir)
  ensure(state.status === status)
  const request = state.requested
  await checkJournal(dir, state, new FileOmegaDurableTaskJournalStore(join(dir, 'tools.jsonl')), versioned(request) ? generalized : graph, suffix)
  const evidence = restore(repo, dir, state.evidence)
  if (versioned(request)) {
    ensure(same(request, restorePin(repo, request)) && (!evidence.target || same(evidence.target, request)))
  } else if (evidence.target) {
    ensure(typeof evidence.target.issue.caseId === 'number' && (request === null || evidence.target.issue.number === request))
  }
  return { state, evidence }
}

async function locked<T>(data: string, id: string | undefined, operation: (dir: string) => Promise<T>) {
  ensure(process.version === 'v25.5.0')
  const base = join(directory(data, !id), 'github-repair')
  const dir = id === undefined ? allocate(base) : runPath(base, id)
  const rootDir = directory(join(dir, 'omega'), id === undefined)
  const owner = await defineHarness({ name: 'nightfix-github', rootDir, sandbox: 'local' }).start()
  try { return await operation(dir) } finally { await owner.stop() }
}

function report(state: State, patchHash?: string) {
  const status = state.status === 'not-diagnosed' ? 'idle' : state.status
  const mode = versioned(state.requested) ? { version: 2, mode: 'mode' in state.requested.issue ? 'local' : 'github' } : {}
  return { repository, ...mode, runId: state.runId, status, patchHash, completed: state.completed,
    evidence: state.evidence, remoteSonar: 'unverified' }
}

// Called synchronously from the checkpoint barrier, after drive verified the
// receipts. Full journal and artifact admission is still required on recovery.
export function localCheckpoint(data: string, id: string, target: Pin, name: Stage, retry?: Retry) {
  const dir = runPath(join(directory(data), 'github-repair'), id)
  const state = snapshot(retry ? retryPath(dir) : dir)
  ensure(state.status === 'running' && 'mode' in target.issue && same(state.requested, target) && state.completed.at(-1) === name)
  validateCheckpoint(state, generalized)
  const { runId, receiptHash } = state.evidence[name]!
  return { stage: name, stageId: runId, receiptHash, checkpointId: state.checkpoint!.id }
}

async function denied(repo: string, dir: string, expected: Pin, binding: string, retry?: Retry) {
  const prior = snapshot(dir)
  ensure(same(prior.requested, expected))
  return { prior, ...await deferred(repo, dir, prior, expected, binding, generalized, undefined, retry) }
}

export async function inspectDenial(ctx: Context, id: string, expected: Pin, binding: string) {
  const dir = runPath(join(directory(ctx.data), 'github-repair'), id)
  return denied(ctx.repo, dir, expected, binding)
}

// A shift owns a private child namespace. Admit only the exact local v2 request, never
// a report alone, a GitHub pin or a later recheck. A crash may precede report creation.
export async function inspectLocal(ctx: Context, id: string, expected: Pin, attempt?: { retry: Retry, binding: string }) {
  const root = runPath(join(directory(ctx.data), 'github-repair'), id)
  const original = attempt && await denied(ctx.repo, root, expected, attempt.binding, attempt.retry)
  const dir = attempt ? retryPath(root) : root
  const status = JSON.parse(read(join(dir, 'state.json'))).status
  ensure(status === 'running' || status === 'local_verified' || status === 'review')
  const { state, evidence } = await load(ctx.repo, dir, status, attempt && original ?
    { taskId: attempt.retry.attemptId, prefix: original.prior.completed.length } : undefined)
  if (attempt && original) validateFork(dir, original.prior, state, attempt.retry, original.denial)
  ensure('mode' in expected.issue && same(state.requested, expected))
  let patchHash: string | undefined
  if (status === 'local_verified') {
    ensure(state.checkpoint?.phase === 'finished' && state.evidence.guardian && evidence.target)
    const rebuilt = stage(ctx.repo, expected, evidence.test, evidence.edited)
    ensure(rebuilt.tree === evidence.tree && rebuilt.patchHash === evidence.patchHash)
    patchHash = rebuilt.patchHash
  }
  const path = join(dir, 'report.json')
  if (lstatSync(path, { throwIfNoEntry: false })) {
    ensure(status !== 'running' && read(path) === JSON.stringify(report(state, patchHash)) + '\n')
  }
  return { state, patchHash }
}

export async function preview({ repo, data, transport }: Context, options: {
  issue?: number, request?: Request, resume?: string, signal?: AbortSignal, started?: (id: string) => void,
  afterCheckpoint?: (stage: Stage, runId: string) => Promise<void>
  shift?: { target: Pin, deadline: number, watch?: { binding: string, observation: Observation, retry?: Retry } }
} = {}) {
  ensure([options.resume, options.request, options.issue].filter(x => x !== undefined).length <= 1)
  const requested = options.request ? await prepare({ repo, data, transport }, options.request, AbortSignal.timeout(90_000)) : options.issue ?? null
  return locked(data, options.resume, async dir => {
    ensure(!existsSync(join(dir, 'report.json')))
    const shift = options.shift, watch = shift?.watch, retry = watch?.retry
    let s: State
    if (retry) {
      ensure(options.resume && shift && watch && Date.now() >= retry.denial.reset && Date.now() < shift.deadline)
      const original = await denied(repo, dir, shift.target, watch.binding)
      ensure(same(original.link, retry.denial))
      options.signal?.throwIfAborted()
      s = fork(dir, original.prior, original.files, retry)
      dir = retryPath(dir)
    } else s = options.resume ? (await load(repo, dir, 'running')).state : create(dir, requested)
    if (shift) ensure('mode' in shift.target.issue && same(shift.target, s.requested))
    const workflow = versioned(s.requested) ? generalized : graph
    if (options.resume && versioned(s.requested)) await current(repo, s.requested, transport, AbortSignal.timeout(90_000))
    if (!options.resume && versioned(s.requested)) atomic(join(dir, 'tools.jsonl'), '')
    const store = new FileOmegaDurableTaskJournalStore(join(dir, 'tools.jsonl'))
    save(dir, s, { type: options.resume ? 'resumed' : 'started' })
    options.started?.(s.runId)
    const budget = versioned(s.requested) ? 960_000 : 600_000
    const expires = Math.min(shift?.deadline ?? Infinity, Date.now() + budget)
    const deadline = AbortSignal.timeout(budget)
    const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline
    let patchHash: string | undefined
    try {
      const perform = performer(s.requested ?? undefined, transport, expires, watch?.observation)
      // Synchronous Git and Node checks can delay timer delivery. Gate each external
      // dispatch on wall time as well as the signal checked by drive().
      if (s.checkpoint?.phase !== 'finished') await drive(repo, dir, s, store, signal, options.afterCheckpoint,
        workflow, restore, (repo, dir, stage, links, signal, intent) =>
          perform(repo, dir, stage, links, signal, child => {
            if (shift) ensure(Date.now() < expires && (!retry || Date.now() >= retry.denial.reset))
            intent(child)
          }), retry?.attemptId)
      signal.throwIfAborted()
      await checkJournal(dir, s, store, workflow, retry && { taskId: retry.attemptId, prefix: stages.indexOf(retry.denial.role) })
      ensure(s.checkpoint?.phase === 'finished' && s.evidence.guardian)
      const verifiedHash = restore(repo, dir, s.evidence).patchHash
      signal.throwIfAborted()
      ensure(Date.now() < expires)
      patchHash = verifiedHash
      s.status = 'local_verified'
    } catch (error) {
      // Preserve the last durable checkpoint on a shift shutdown. Admission still
      // rejects any outstanding dispatch or unverified native claim on resume.
      if (shift && options.signal?.aborted) throw error
      if (shift && watch?.observation.denial && !signal.aborted && Date.now() < expires) {
        if (!retry) {
          save(dir, s)
          await deferred(repo, dir, s, shift.target, watch.binding, workflow, watch.observation.denial)
          return report(s)
        }
        watch.observation.failure = 'quota_repeated'
      }
      s.status = error instanceof StageStop ? error.status : 'review'
    }
    save(dir, s, { type: 'finished' })
    const result = report(s, patchHash)
    atomic(join(dir, 'report.json'), JSON.stringify(result) + '\n')
    return result
  })
}

async function reviewed(repo: string, dir: string) {
  const original = await load(repo, dir, 'review')
  ensure(read(join(dir, 'report.json')) === JSON.stringify(report(original.state)) + '\n')
  return original
}

// Preserve the original failed Omega journal and report. Run only the independent verifier.
export async function recheck(ctx: Context, id: string) {
  return locked(ctx.data, id, async dir => {
    const { state, evidence } = await reviewed(ctx.repo, dir)
    const path = join(dir, 'recheck.json')
    ensure(evidence.target && !existsSync(path) && !existsSync(join(dir, 'guardian.json')) &&
      !existsSync(join(dir, 'publication.json')))
    const signal = AbortSignal.timeout(420_000)
    await current(ctx.repo, evidence.target, ctx.transport, signal)
    const links = { ...state.evidence }
    const guardian = await performer(undefined, ctx.transport)(ctx.repo, dir, 'guardian', links, signal,
      () => { throw new Error('Model dispatch forbidden during verification') })
    const { patchHash } = restore(ctx.repo, dir, links)
    const result = { runId: id, status: 'local_verified', previous: 'review', guardian, patchHash }
    atomic(path, JSON.stringify(result) + '\n')
    return result
  })
}

async function verified(repo: string, dir: string, digest: string) {
  const path = join(dir, 'recheck.json')
  if (existsSync(path)) {
    const { state } = await reviewed(repo, dir)
    const raw = read(path, 2048)
    const { guardian } = JSON.parse(raw)
    const evidence = restore(repo, dir, { ...state.evidence, guardian })
    ensure(raw === JSON.stringify({ runId: state.runId, status: 'local_verified', previous: 'review',
      guardian, patchHash: evidence.patchHash }) + '\n')
    return evidence
  }
  const { state, evidence } = await load(repo, dir, 'local_verified')
  ensure(state.checkpoint?.phase === 'finished' && state.evidence.guardian)
  ensure(read(join(dir, 'report.json')) === JSON.stringify(report(state, digest)) + '\n')
  return evidence
}

export async function approved<T>(ctx: Context, id: string, digest: string,
  operation: (input: Approval) => Promise<T>) {
  return locked(ctx.data, id, async dir => {
    const { target, test, edited, patchHash, tree } = await verified(ctx.repo, dir, digest)
    ensure(target && !('mode' in target.issue) && patchHash === digest, 'Not an approved GitHub repair')
    const rebuilt = stage(ctx.repo, target, test, edited)
    ensure(rebuilt.tree === tree && rebuilt.patchHash === digest)
    return operation({ dir, target, tree, patchHash, files: rebuilt.files, runId: id, branch: `nightfix/repair-${id}` })
  })
}

export type Approval = { dir: string, target: NonNullable<ReturnType<typeof restore>['target']>, tree: string,
  patchHash: string, files: ReturnType<typeof stage>['files'], runId: string, branch: string }
