import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { guardianProcess } from '../../guardian/agent.ts'
import { atomic, directory, ensure, hash, read, uuid } from '../../omega-tirion/storage.ts'
import { TirionWorker } from '../../omega-tirion/worker.ts'
import { repository } from '../../scout/github.ts'
import { omegaId } from '../../surgeon/handoff.ts'
import { stages, StageStop, type Stage } from '../stages.ts'
import type { Links } from '../state.ts'
import { checkout, diagnose, local, originalSource, pin, regression, repair, restorePin, stage, type Pin } from './checkout.ts'
import { boundary, checks, contract, excerpt, regressionText, validateEdit, validateTest, type CaseId } from './contract.ts'
import { diagnostic, type Example, type Role } from './diagnostic.ts'
import { watched, type Observation } from './quota.ts'
import { main, select, sha } from './scout.ts'

export async function scout(repo: string, issue: number | undefined, transport: typeof fetch, signal: AbortSignal, v2 = false) {
  const selected = await select(issue, transport, signal, v2)
  if (!selected) return
  const { base, tree } = await main(transport, signal)
  return pin(repo, selected, base, tree)
}

export async function current(repo: string, target: Pin, transport: typeof fetch, signal: AbortSignal) {
  const latest = 'mode' in target.issue ? local(repo, target.issue, target.base)
    : await scout(repo, target.issue.number, transport, signal, typeof target.issue.caseId !== 'number')
  ensure(same(latest, target), 'Stale target')
}

async function edit(runId: string, signal: AbortSignal, original: string, id: number, test?: string) {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-edit-'))
  const { code } = contract(id)
  const part = excerpt(original)
  const worker = new TirionWorker(runId, signal)
  try {
    writeFileSync(join(root, 'diagnose.ts'), part)
    if (test) writeFileSync(join(root, 'regression.test.ts'), test)
    const task = test
      ? `Edit only diagnose.ts. Match ${code} only outside longer decimal numbers. Replace the regex alternative ${code} with ${boundary(code)}. Preserve every other byte.`
      : `Create only regression.test.ts with exactly the following bytes including final newline. The import resolves in the project.\n${regressionText(id)}`
    const result = await worker.run(root, `Do not run commands or add other files. ${task}`)
    signal.throwIfAborted()
    ensure(same(readdirSync(directory(root)).sort(), ['diagnose.ts', 'regression.test.ts']))
    const source = read(join(root, 'diagnose.ts'), 2048)
    const generated = read(join(root, 'regression.test.ts'), 512)
    ensure(generated === regressionText(id) && (test ? generated === test : source === part))
    if (test) validateEdit(original, source, id)
    return { text: test ? source : generated, result }
  } finally {
    worker.dispose()
    rmSync(root, { recursive: true, force: true })
  }
}

export function workerDetails(value: Awaited<ReturnType<typeof edit>>['result']) {
  const { sessionId, modelSteps, attempt, status, exitCode, durationMs } = value
  ensure(omegaId(sessionId, 'subagent_session_') && Number.isSafeInteger(modelSteps) && modelSteps > 0 &&
    modelSteps <= 8 && attempt === 1 && status === 'succeeded' && exitCode === 0 && Number.isSafeInteger(durationMs) && durationMs >= 0)
  return { sessionId, modelSteps, attempt, status, exitCode, durationMs }
}

function diagnosis(id: Example, proposal: unknown, original: string, worker: ReturnType<typeof workerDetails>) {
  diagnostic.validateCause(id, proposal)
  return { worker, observed: diagnostic.resolve(id).actual, proposal, proposalHash: hash(JSON.stringify(proposal)),
    excerptHash: hash(diagnostic.excerpt(original)) }
}

async function delegate(dir: string, runId: string, signal: AbortSignal, original: string, id: Example, role: Role, test: string, watch?: Observation) {
  const root = mkdtempSync(join(tmpdir(), 'nightfix-role-'))
  const worker = new TirionWorker(runId, signal)
  const part = diagnostic.excerpt(original)
  const start = Date.now()
  let completed
  try {
    writeFileSync(join(root, 'diagnose.ts'), part, { mode: 0o600, flag: 'wx' })
    if (role === 'surgeon') writeFileSync(join(root, 'regression.test.ts'), test, { mode: 0o600, flag: 'wx' })
    const task = diagnostic.task(id, role)
    const result = watch ? await watched(worker, root, task, signal, role, runId, part, test, watch) : await worker.run(root, task)
    completed = workerDetails(result)
    signal.throwIfAborted()
    const artifact = role === 'detective' ? 'cause.json' : 'regression.test.ts'
    const files = readdirSync(directory(root))
    ensure(files.length === 2 && files.includes(artifact) && files.includes('diagnose.ts'))
    const source = read(join(root, 'diagnose.ts'), 2048)
    const response = read(join(root, artifact), 512)
    if (role !== 'surgeon') ensure(source === part)
    if (role === 'detective') {
      const proposal = JSON.parse(response)
      diagnostic.validateCause(id, proposal)
      ensure(response.replace(/[ \r\n\t]/g, '') === JSON.stringify(proposal))
    } else if (role === 'reproducer') diagnostic.validateTest(id, response)
    else {
      ensure(test === response)
      diagnostic.validateEdit(original, source, id)
    }
    return { result, text: role === 'surgeon' ? source : response }
  } catch {
    if (!watch?.denial) atomic(join(dir, 'worker-failure.json'), JSON.stringify({ role, runId, attempt: 1, durationMs: Date.now() - start,
      outcome: completed ? 'rejected' : 'unconfirmed', worker: completed, excerptHash: hash(part) }) + '\n')
    throw new Error('Worker did not produce a verified artifact')
  } finally {
    worker.dispose()
    rmSync(root, { recursive: true, force: true })
  }
}

function red(id: CaseId, test: string) {
  const { actual, expected } = contract(id)
  validateTest(id, test)
  return { testHash: hash(test), before: { tests: 1, failed: 1, skipped: 0, code: 'ERR_ASSERTION', actual, expected } }
}
export function green(id: CaseId, test: string, edited: string) {
  return { ...red(id, test), editHash: hash(edited), after: { tests: 1, passed: 1, skipped: 0, independent: checks(id).length } }
}

function guardianHashes(repo: string, target: Pin, edited: string) {
  const id = target.issue.caseId
  if (typeof id === 'number') return {}
  const original = originalSource(repo, target)
  return { originalHash: hash(original), fixedHash: hash(validateEdit(original, edited, id)),
    controlsHash: hash(JSON.stringify(checks(id))) }
}

export function restore(repo: string, dir: string, links: Links) {
  const keys = Object.keys(links)
  ensure(same(keys, stages.slice(0, keys.length)))
  const seen = new Set<string>()
  let parent = hash(basename(dir))
  let target: Pin | undefined, test = '', edited = '', patchHash = '', tree = ''
  for (const name of stages.slice(0, keys.length)) {
    const link = links[name]!
    const raw = read(join(dir, `${name}.json`), 4096)
    const r = JSON.parse(raw)
    const { runId } = r
    ensure(typeof runId === 'string' && uuid.test(runId) && !seen.has(runId) && same(link, { runId, receiptHash: hash(raw) }))
    seen.add(runId)
    let result: object
    if (name === 'scout') {
      target = restorePin(repo, r.target)
      result = { target }
    } else {
      ensure(target)
      const id = target.issue.caseId
      if (name === 'detective' && typeof id === 'number') result = { observed: contract(id).actual }
      else if (name === 'guardian') {
        const { processId, tests } = r
        ensure(omegaId(processId, 'agent_process_') && Number.isSafeInteger(tests) && tests >= 2)
        sha(r.tree)
        tree = r.tree
        patchHash = hash(read(join(dir, 'repair.diff'), 8192))
        result = { ...green(id, test, edited), ...guardianHashes(repo, target, edited), processId, tests, build: 'passed', tree, patchHash }
      } else {
        const worker = workerDetails(r.worker)
        ensure(!seen.has(worker.sessionId))
        seen.add(worker.sessionId)
        if (name === 'detective') {
          ensure(typeof id !== 'number')
          result = diagnosis(id, r.proposal, originalSource(repo, target), worker)
        } else if (name === 'reproducer') {
          test = read(join(dir, 'regression.test.ts'), 512)
          result = { worker, ...red(id, test) }
        } else {
          edited = read(join(dir, 'diagnose.ts'), 2048)
          validateEdit(originalSource(repo, target), edited, id)
          result = { worker, ...green(id, test, edited) }
        }
      }
    }
    ensure(raw === JSON.stringify({ repository, name, runId, parent, ...result }) + '\n')
    parent = link.receiptHash
  }
  return { target, test, edited, patchHash, tree }
}

export function performer(issue: number | Pin | undefined, transport: typeof fetch, deadline = Infinity, watch?: Observation) {
  return async (repo: string, dir: string, name: Stage, links: Links, signal: AbortSignal, intent: (id: string) => void) => {
    const { target, test, edited } = restore(repo, dir, links)
    const runId = randomUUID()
    const parent = links[stages[stages.indexOf(name) - 1]]?.receiptHash ?? hash(basename(dir))
    function receipt(result: object) {
      const raw = JSON.stringify({ repository, name, runId, parent, ...result }) + '\n'
      atomic(join(dir, `${name}.json`), raw)
      return { runId, receiptHash: hash(raw) }
    }
    let result: object
    if (name === 'scout') {
      const selection = typeof issue === 'object' ? issue : await scout(repo, issue, transport, signal)
      if (!selection) throw new StageStop('not-diagnosed', receipt({ status: 'idle' }))
      result = { target: selection }
    } else {
      ensure(target)
      const id = target.issue.caseId
      if (name === 'detective' && typeof id === 'number') {
        checkout(repo, target, root => diagnose(root, id))
        result = { observed: contract(id).actual }
      } else if (name === 'guardian') {
        const { diff, facts } = await guardianProcess(async (_root, processId, processSignal) => {
          const active = AbortSignal.any([signal, processSignal])
          if (typeof id !== 'number') await current(repo, target, transport, active)
          active.throwIfAborted()
          ensure(Date.now() < deadline)
          const checked = 'mode' in target.issue ? await stage(repo, target, test, edited, active)
            : stage(repo, target, test, edited, true)
          active.throwIfAborted()
          if (typeof id !== 'number') await current(repo, target, transport, active)
          const { diff, tree, patchHash, tests } = checked
          const facts = { ...green(id, test, edited), ...guardianHashes(repo, target, edited), processId, tests, build: 'passed', tree, patchHash }
          active.throwIfAborted()
          return { diff, facts }
        })
        signal.throwIfAborted()
        ensure(Date.now() < deadline)
        atomic(join(dir, 'repair.diff'), diff)
        result = facts
      } else {
        const original = checkout(repo, target, (root, original) => {
          if (name === 'detective') diagnose(root, id)
          if (name === 'surgeon') regression(root, id, test, true)
          return original
        })
        await current(repo, target, transport, signal)
        intent(runId)
        const generated = typeof id === 'number' ? await edit(runId, signal, original, id, test || undefined)
          : await delegate(dir, runId, signal, original, id, name, test, watch)
        const worker = workerDetails(generated.result)
        const { text } = generated
        if (name === 'detective') {
          ensure(typeof id !== 'number')
          result = diagnosis(id, JSON.parse(text), original, worker)
        } else if (name === 'reproducer') {
          checkout(repo, target, root => regression(root, id, text, true))
          atomic(join(dir, 'regression.test.ts'), text)
          result = { worker, ...red(id, text) }
        } else {
          checkout(repo, target, root => repair(root, original, id, test, text))
          atomic(join(dir, 'diagnose.ts'), text)
          result = { worker, ...green(id, test, text) }
        }
      }
    }
    return links[name] = receipt(result)
  }
}
