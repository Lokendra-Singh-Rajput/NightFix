import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual as same } from 'node:util'
import { guardianProcess } from '../../../guardian/agent.ts'
import { responseData } from '../../../guardian/pr.ts'
import { atomic, ensure, hash, read, saveArtifact } from '../../../omega-tirion/storage.ts'
import { source } from '../diagnostic.ts'
import { checkDraft, checks, followupPublisher, graphql } from '../publish.ts'
import { object, sha } from '../scout.ts'
import { ref, refresh, unchanged, type Bound, type Revision } from './binding.ts'
import type { Attempt, rebuild } from './correction.ts'
import { observe } from './inspect.ts'

type Patch = ReturnType<typeof rebuild>
const mutation = `mutation Correct($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid } }
}`

async function upload(transport: typeof fetch, input: object, signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  deadline.throwIfAborted()
  const response = await transport(graphql, { method: 'POST', signal: deadline, credentials: 'omit', redirect: 'error',
    cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: mutation, variables: { input } }) })
  const result = await responseData(response)
  ensure(!('errors' in result))
  object(result.data)
  object(result.data.createCommitOnBranch)
  const { commit } = result.data.createCommitOnBranch
  object(commit)
  sha(commit.oid)
  return commit.oid
}

// With a validated commit and ref, poll only public data. Rebind the draft around
// each observation and verify the entire lineage again after checks before success.
async function wait(b: Bound, attempt: Attempt, revision: Revision, signal: AbortSignal) {
  return guardianProcess(async (_root, processId, processSignal) => {
    const active = AbortSignal.any([signal, processSignal])
    const observeHead = () => observe(b.j.pr, b.ctx.transport, active,
      row => checkDraft(row, b.a, { ...b.j, head: revision.head }))
    const pauses = [0, 5000, 10000, 20000]
    for (const [index, pause] of pauses.entries()) {
      const last = index === pauses.length - 1
      if (pause) await delay(pause, undefined, { signal: active })
      active.throwIfAborted()
      const after = await observeHead()
      const result = { processId, after, head: revision.head, polls: index + 1 }
      if ('headSha' in after) {
        ensure(after.headSha === revision.head)
        if (after.analyzedAt > attempt.before.analyzedAt) {
          if (after.status !== 'gate_ok') return { ...result, status: after.status, checks: 'unverified' }
          const passed = await checks(b.ctx.transport, revision.head, active)
          if (passed) {
            ensure(same(after, await observeHead()), 'Analysis changed')
            await refresh(b, active, revision)
            return { ...result, status: 'remote_verified', checks: 'success' }
          }
          if (last) return { ...result, status: 'checks_blocked', checks: 'not_successful' }
        }
      } else if (after.status !== 'pending' && after.status !== 'stale') return { ...result, status: after.status, checks: 'unverified' }
      if (last) return { ...result, status: 'pending', reason: 'awaiting_new_analysis', checks: 'unverified' }
    }
    throw new Error('Polling exhausted')
  })
}

export async function followup(b: Bound, dir: string, attempt: Attempt, patch: Patch, action: 'update' | 'verify',
  signal: AbortSignal, publisher = followupPublisher) {
  const { patchHash, tree } = patch
  const { origin, before } = attempt
  const parent = b.j.head
  const message = `NightFix correction ${attempt.runId} ${patchHash}`
  const input = { branch: { repositoryNameWithOwner: origin.repository, branchName: b.a.branch },
    expectedHeadOid: parent, message: { headline: message },
    fileChanges: { additions: [{ path: source, contents: Buffer.from(patch.files[0].content).toString('base64') }] } }
  const identity = { ...origin, attempt: attempt.number, attemptId: attempt.runId, before, patchHash, correctedTree: tree }
  const intent = join(dir, 'intent.json'), receipt = join(dir, 'response.json')
  const payload = { ...identity, stateHash: hash(read(join(dir, 'state.json'))), mutationHash: hash(JSON.stringify(input)) }
  const record = JSON.stringify({ ...payload, checksum: hash(JSON.stringify(payload)) }) + '\n'
  const report = (status: string, facts?: Awaited<ReturnType<typeof wait>>) => {
    const result = { ...identity, originalHead: parent, ...facts, status, head: facts?.head ?? null,
      after: facts?.after ?? null, exitCode: status === 'remote_verified' ? 0 : 1 }
    const raw = JSON.stringify({ ...result, at: new Date().toISOString() }) + '\n'
    // Keep earlier observations immutable; report.json is just the latest view.
    saveArtifact(join(dir, `remote-${hash(raw)}.json`), raw)
    atomic(join(dir, 'report.json'), raw)
    return result
  }
  if (!existsSync(intent)) {
    ensure(action === 'update' && !existsSync(receipt) && !existsSync(join(dir, 'report.json')), 'Missing approval intent')
    ensure((b.ctx.transport === fetch) === (publisher === followupPublisher), 'Publisher mode mismatch')
    await unchanged(b, before, signal)
    const transport = publisher()
    signal.throwIfAborted()
    saveArtifact(intent, record)
    report('mutation_pending')
    try {
      const head = await upload(transport, input, signal)
      saveArtifact(receipt, JSON.stringify({ head, intentHash: hash(record) }) + '\n')
    } catch { return report(signal.aborted ? 'cancelled' : 'mutation_uncertain') }
  }
  // Intent already exists even if the connection died before any response. Never POST again.
  ensure(read(intent) === record)
  report('reconciling')
  try {
    const head = await ref(b, signal)
    if (head === parent) return report('mutation_uncertain')
    if (existsSync(receipt)) ensure(read(receipt) === JSON.stringify({ head, intentHash: hash(record) }) + '\n')
    const revision = { head, parent, tree, message }
    await refresh(b, signal, revision)
    saveArtifact(join(dir, 'revision.json'), JSON.stringify({ ...revision, intentHash: hash(record) }) + '\n')
    const result = await wait(b, attempt, revision, signal)
    signal.throwIfAborted()
    return report(result.status, result)
  } catch { return report(signal.aborted ? 'cancelled' : 'blocked') }
}
