import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { defineWorkflow, FileOmegaDurableTaskJournalStore, toolStep } from '@future-agi/omega-core'
import { defineHarness } from '@future-agi/omega-sdk'
import { allocate, atomic, directory, ensure, hash, read, runPath } from '../../omega-tirion/storage.ts'
import { repository } from '../../scout/github.ts'
import { drive } from '../index.ts'
import { stages, StageStop, type Stage } from '../stages.ts'
import { checkJournal, initial, save, type WorkflowState } from '../state.ts'
import { stage } from './checkout.ts'
import { sourceHash, testsHash } from './contract.ts'
import { positive } from './scout.ts'
import { current, performer, restore } from './stages.ts'

const graph = defineWorkflow({ id: 'nightfix-github-4b', name: 'NightFix GitHub',
  steps: stages.map(name => toolStep(name, name, { arguments: {} })) }).workflow

type State = WorkflowState & { requested: number | null }
export type Context = { repo: string, data: string, transport: typeof fetch }

function create(dir: string, requested: number | null): State {
  if (requested !== null) positive(requested)
  const state = initial(dir)
  return { ...state, versions: { ...state.versions, sourceHash: hash(sourceHash + testsHash) }, requested }
}

async function load(repo: string, dir: string, status: 'running' | 'local_verified' | 'review') {
  const raw = read(join(dir, 'state.json'))
  const { checksum, ...state } = JSON.parse(raw)
  const expected = create(dir, state.requested)
  ensure(checksum === hash(JSON.stringify(state)) && raw === JSON.stringify({ ...state, checksum }) + '\n')
  const requiredKeys = [...Object.keys(expected), 'checkpoint', 'workflowRunId']
  ensure(state.runId === basename(dir) && same(state.versions, expected.versions) && state.status === status &&
    Object.keys(state).length === requiredKeys.length && requiredKeys.every(key => Object.hasOwn(state, key)))
  await checkJournal(dir, state, new FileOmegaDurableTaskJournalStore(join(dir, 'tools.jsonl')), graph)
  const evidence = restore(repo, dir, state.evidence)
  if (evidence.target && state.requested !== null) ensure(evidence.target.issue.number === state.requested)
  return { state: state as State, evidence }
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
  return { repository, runId: state.runId, status, patchHash, completed: state.completed,
    evidence: state.evidence, remoteSonar: 'unverified' }
}

export async function preview({ repo, data, transport }: Context, options: {
  issue?: number, resume?: string, signal?: AbortSignal, started?: (id: string) => void,
  afterCheckpoint?: (stage: Stage, runId: string) => Promise<void>
} = {}) {
  ensure(options.resume === undefined || options.issue === undefined)
  return locked(data, options.resume, async dir => {
    ensure(!existsSync(join(dir, 'report.json')))
    const s = options.resume ? (await load(repo, dir, 'running')).state : create(dir, options.issue ?? null)
    const store = new FileOmegaDurableTaskJournalStore(join(dir, 'tools.jsonl'))
    save(dir, s, { type: options.resume ? 'resumed' : 'started' })
    options.started?.(s.runId)
    const deadline = AbortSignal.timeout(600_000)
    const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline
    let patchHash: string | undefined
    try {
      if (s.checkpoint?.phase !== 'finished') await drive(repo, dir, s, store, signal, options.afterCheckpoint,
        graph, restore, performer(s.requested ?? undefined, transport))
      signal.throwIfAborted()
      await checkJournal(dir, s, store, graph)
      ensure(s.checkpoint?.phase === 'finished' && s.evidence.guardian)
      patchHash = restore(repo, dir, s.evidence).patchHash
      s.status = 'local_verified'
    } catch (error) {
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
    const signal = AbortSignal.timeout(300_000)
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
    ensure(target && patchHash === digest)
    const rebuilt = stage(ctx.repo, target, test, edited)
    ensure(rebuilt.tree === tree && rebuilt.patchHash === digest)
    return operation({ dir, target, tree, patchHash, files: rebuilt.files, runId: id, branch: `nightfix/repair-${id}` })
  })
}

export type Approval = { dir: string, target: NonNullable<ReturnType<typeof restore>['target']>, tree: string,
  patchHash: string, files: ReturnType<typeof stage>['files'], runId: string, branch: string }
