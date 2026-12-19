import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { guardianProcess } from '../../../guardian/agent.ts'
import { directory, ensure, hash, read, saveArtifact, uuid } from '../../../omega-tirion/storage.ts'
import { TirionWorker } from '../../../omega-tirion/worker.ts'
import { omegaId } from '../../../surgeon/handoff.ts'
import { stages, type Stage } from '../../stages.ts'
import type { Links } from '../../state.ts'
import { checkout, originalSource, regression, stage } from '../checkout.ts'
import { diagnostic } from '../diagnostic.ts'
import { positive, sha } from '../scout.ts'
import { green, workerDetails } from '../stages.ts'
import { attribution, unchanged, type Bound } from './binding.ts'
import { rule, type Analysis } from './inspect.ts'

export type Attempt = { runId: string, number: number, previous: string, origin: Bound['origin'], before: Analysis }
const guidance = { [rule]: 'Use decimal digit shorthand for the paired digit classes of this one numeric guard. Keep both lookarounds, the alternative, flags and every other byte unchanged.' }

// The model supplies the entire edited excerpt. The v2 grammar admits only two paired
// numeric guards; the original and any change outside that alternative are ineligible.
function validate(b: Bound, edited: string) {
  ensure(edited !== diagnostic.excerpt(b.text), 'Unchanged edit')
  const fixed = diagnostic.validateEdit(originalSource(b.ctx.repo, b.a.target), edited, b.id)
  ensure(hash(fixed) !== b.origin.sourceHash)
  return fixed
}

async function delegate(b: Bound, dir: string, runId: string, signal: AbortSignal, before: Analysis) {
  const { line, columns } = attribution(b, before)
  const root = mkdtempSync(join(tmpdir(), 'nightfix-feedback-'))
  const worker = new TirionWorker(runId, signal)
  try {
    const path = join(root, 'diagnose.ts')
    writeFileSync(path, diagnostic.excerpt(b.text), { flag: 'wx', mode: 0o600 })
    const details = workerDetails(await worker.run(root, `Edit only diagnose.ts. Do not run commands or create files. ${rule}, excerpt line ${line}, zero-based half-open columns ${JSON.stringify(columns)}. ${guidance[rule]}`))
    signal.throwIfAborted()
    let edited: string
    try {
      ensure(same(readdirSync(directory(root)), ['diagnose.ts']))
      edited = read(path, 2048)
      validate(b, edited)
    } catch {
      // Only a completed, positively rejected answer can permit an explicit second attempt.
      saveArtifact(join(dir, 'rejected.json'), JSON.stringify({ runId, worker: details }) + '\n')
      throw new Error('Rejected correction')
    }
    saveArtifact(join(dir, 'diagnose.ts'), edited)
    return { worker: details, editHash: hash(edited) }
  } finally {
    worker.dispose()
    rmSync(root, { recursive: true, force: true })
  }
}

export function rebuild(b: Bound, dir: string, verify = false) {
  const edited = read(join(dir, 'diagnose.ts'), 2048)
  validate(b, edited)
  const result = stage(b.ctx.repo, b.a.target, b.test, edited, verify, { tree: b.a.tree, source: b.text })
  ensure(result.patchHash !== b.a.patchHash && result.tree !== b.a.tree && result.files[1].content === b.test)
  return result
}

export function correction(b: Bound, attempt: Attempt) {
  const { before } = attempt
  const parent = hash(JSON.stringify(attempt))
  const scout = { origin: b.origin, before }
  const detective = { rule, ...attribution(b, before) }
  const reproducer = { testHash: b.origin.testHash, red: 'ERR_ASSERTION' }
  function guardian(dir: string, processId: string, tests: number, tree: string) {
    ensure(omegaId(processId, 'agent_process_'))
    positive(tests)
    sha(tree)
    const edited = read(join(dir, 'diagnose.ts'), 2048)
    return { ...green(b.id, b.test, edited), processId, tests, build: 'passed', tree,
      fixedHash: hash(validate(b, edited)), controlsHash: hash(JSON.stringify(diagnostic.controls(b.id))),
      patchHash: hash(read(join(dir, 'correction.diff'), 8192)) }
  }

  function restore(_repo: string, dir: string, links: Links) {
    const names = Object.keys(links) as Stage[]
    ensure(same(names, stages.slice(0, names.length)))
    const seen = new Set<string>()
    let previous = parent
    let verified
    for (const name of names) {
      const raw = read(join(dir, `${name}.json`), 4096)
      const r = JSON.parse(raw)
      const { runId } = r
      ensure(uuid.test(runId) && !seen.has(runId) && same(links[name], { runId, receiptHash: hash(raw) }))
      seen.add(runId)
      let facts: object
      if (name === 'guardian') {
        verified = guardian(dir, r.processId, r.tests, r.tree)
        facts = verified
      } else if (name === 'surgeon') {
        const edited = read(join(dir, 'diagnose.ts'), 2048)
        validate(b, edited)
        facts = { worker: workerDetails(r.worker), editHash: hash(edited) }
      } else facts = { scout, detective, reproducer }[name]
      ensure(raw === JSON.stringify({ name, runId, parent: previous, ...facts }) + '\n')
      previous = hash(raw)
    }
    return verified
  }

  async function execute(repo: string, dir: string, name: Stage, links: Links, signal: AbortSignal, intent: (id: string) => void) {
    const runId = randomUUID()
    const previous = links[stages[stages.indexOf(name) - 1]]?.receiptHash ?? parent
    let facts: object
    if (name === 'surgeon') {
      await unchanged(b, before, signal)
      intent(runId)
      facts = await delegate(b, dir, runId, signal, before)
    } else if (name === 'guardian') {
      facts = await guardianProcess(async (_root, processId) => {
        const { diff, tree, tests } = rebuild(b, dir, true)
        await unchanged(b, before, signal)
        saveArtifact(join(dir, 'correction.diff'), diff)
        return guardian(dir, processId, tests, tree)
      })
    } else {
      if (name === 'reproducer') checkout(repo, b.a.target, root => regression(root, b.id, b.test, true))
      facts = { scout, detective, reproducer }[name]
    }
    signal.throwIfAborted()
    const raw = JSON.stringify({ name, runId, parent: previous, ...facts }) + '\n'
    saveArtifact(join(dir, `${name}.json`), raw)
    return links[name] = { runId, receiptHash: hash(raw) }
  }
  return { restore, execute }
}
