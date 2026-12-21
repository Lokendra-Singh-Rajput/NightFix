import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { checkPr, get } from '../../guardian/pr.ts'
import { atomic, ensure, hash, read } from '../../omega-tirion/storage.ts'
import { repository } from '../../scout/github.ts'
import { api, object, positive, sha } from './scout.ts'
import { current } from './stages.ts'
import { approved, type Approval, type Context } from './workflow.ts'

// This transport exists only inside the explicit publication path. Never inject into Scout or Guardian.
function authorized(allowed: (url: string) => boolean): typeof fetch {
  const gh = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'].find(path => existsSync(path))
  ensure(gh)
  const token = execFileSync(gh, ['auth', 'token', '--hostname', 'github.com', '--no-refresh'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim()
  ensure(token && !/\s/.test(token))
  return (url, init) => {
    ensure(typeof url === 'string' && allowed(url))
    const headers = new Headers(init?.headers)
    headers.set('authorization', `Bearer ${token}`)
    return fetch(url, { ...init, headers, redirect: 'error' })
  }
}

function authenticated() {
  return authorized(url => url.startsWith(`${api}/`) || url === 'https://api.github.com/user')
}

export const graphql = 'https://api.github.com/graphql'
export function followupPublisher() {
  return authorized(url => url === graphql)
}

const phases = ['tree', 'commit', 'branch', 'draft', 'published'] as const
type Journal = { phase: typeof phases[number], head?: string, pr?: number, date: string, login: string, user: number }
function binding(a: Approval) {
  return { repository, runId: a.runId, patchHash: a.patchHash, base: a.target.base, tree: a.tree, branch: a.branch }
}
function record(a: Approval, journal: Journal) {
  const payload = { ...binding(a), journal }
  return JSON.stringify({ ...payload, checksum: hash(JSON.stringify(payload)) }) + '\n'
}
function load(a: Approval) {
  const path = join(a.dir, 'publication.json')
  if (!existsSync(path)) return
  const raw = read(path, 2048)
  const j: Journal = JSON.parse(raw).journal
  ensure(raw === record(a, j) && phases.includes(j.phase) && /^[\w-]{1,40}$/.test(j.login) && new Date(j.date).toISOString() === j.date)
  positive(j.user)
  if (phases.indexOf(j.phase) >= 2) sha(j.head)
  if (j.phase === 'published') positive(j.pr)
  return j
}

function message(a: Approval) { return `NightFix repair ${a.runId} ${a.patchHash}` }
function body(a: Approval) { return `Regression for #${a.target.issue.number}\n\n${message(a)}` }
export function checkDraft(data: unknown, a: Approval, j: Journal) {
  object(data)
  const { head, base, number } = data
  positive(number)
  object(head)
  object(head.repo)
  object(base)
  object(base.repo)
  ensure(data.state === 'open' && data.draft === true && data.body === body(a) && (!j.pr || number === j.pr) &&
    head.repo.full_name === repository && head.ref === a.branch && head.sha === j.head &&
    base.repo.full_name === repository && base.ref === 'main' && base.sha === a.target.base)
  return number
}

async function request(transport: typeof fetch, path: string, payload?: object) {
  const response = await transport(`${api}/${path}`, { method: payload ? 'POST' : 'GET', redirect: 'error',
    signal: AbortSignal.timeout(15_000), cache: 'no-store', credentials: 'omit',
    headers: { 'content-type': 'application/json' }, body: payload && JSON.stringify(payload) })
  ensure(!response.redirected && !response.headers.has('content-range') && !/rel="?next/i.test(response.headers.get('link') ?? ''))
  if (!payload && response.status === 404 && path.startsWith('git/ref/heads/')) return null
  ensure(response.status === (payload ? 201 : 200))
  return await response.json() as unknown
}

async function branch(transport: typeof fetch, a: Approval) {
  const ref = await request(transport, `git/ref/heads/${a.branch}`)
  if (ref === null) return null
  object(ref)
  object(ref.object)
  ensure(ref.ref === `refs/heads/${a.branch}` && ref.object.type === 'commit')
  sha(ref.object.sha)
  return ref.object.sha
}

async function verifyCommit(transport: typeof fetch, a: Approval, head: string) {
  const commit = await request(transport, `git/commits/${head}`)
  object(commit)
  object(commit.tree)
  ensure(commit.sha === head && commit.tree.sha === a.tree && commit.message === message(a) &&
    Array.isArray(commit.parents) && commit.parents.length === 1 && commit.parents[0]?.sha === a.target.base)
}

export function publication(a: Approval) {
  const j = load(a)
  ensure(j?.phase === 'published' && j.pr && j.head, 'Missing published draft')
  return { ...j, pr: j.pr, head: j.head }
}

export function originalMessage(a: Approval) { return message(a) }

function commitData(a: Approval, j: Journal) {
  const author = { name: j.login, email: `${j.user}+${j.login}@users.noreply.github.com`, date: j.date }
  const identity = `${author.name} <${author.email}> ${Date.parse(author.date) / 1000} +0000`
  const raw = `tree ${a.tree}\nparent ${a.target.base}\nauthor ${identity}\ncommitter ${identity}\n\n${message(a)}`
  // On a lost POST response, look up the deterministic Git object instead of posting again.
  const expected = execFileSync('/usr/bin/git', ['hash-object', '-t', 'commit', '--stdin'],
    { input: raw, encoding: 'utf8', timeout: 10_000, env: { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()
  sha(expected)
  return { expected, payload: { tree: a.tree, parents: [a.target.base], message: message(a), author, committer: author } }
}

export function publish(ctx: Context, id: string, digest: string, publisher = authenticated) {
  return approved(ctx, id, digest, async a => {
    const signal = AbortSignal.timeout(180_000)
    const refresh = () => current(ctx.repo, a.target, ctx.transport, signal)
    await refresh()
    const transport = publisher()
    const previous = load(a)
    const owner = repository.split('/')[0]
    const pulls = async () => {
      const list = await request(transport, `pulls?state=all&head=${owner}:${a.branch}&per_page=100`)
      ensure(Array.isArray(list) && list.length <= 1)
      return list
    }
    const ref = await branch(transport, a)
    ensure(ref === null ? !previous || phases.indexOf(previous.phase) <= 2 : ref === previous?.head)
    const existing = await pulls()
    ensure(!existing.length || previous?.phase === 'draft' || previous?.phase === 'published')
    let j: Journal
    if (previous) j = previous
    else {
      const { login, id: user } = await get('https://api.github.com/user', transport, signal)
      positive(user)
      ensure(typeof login === 'string' && /^[\w-]{1,40}$/.test(login))
      j = { phase: 'tree', login, user, date: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString() }
    }
    const save = (phase: Journal['phase']) => {
      j.phase = phase
      atomic(join(a.dir, 'publication.json'), record(a, j))
    }
    // A saved phase is an intent, not permission to repeat its POST. Only advance on positive evidence.
    const resume = previous?.phase
    if (!resume || resume === 'tree') {
      let created
      if (resume) created = await request(transport, `git/trees/${a.tree}`)
      else {
        await refresh()
        save('tree')
        created = await request(transport, 'git/trees', { base_tree: a.target.tree,
          tree: a.files.map(file => ({ ...file, type: 'blob', mode: '100644' })) })
      }
      object(created)
      ensure(created.sha === a.tree)
    }
    if (!j.head) {
      const { expected, payload } = commitData(a, j)
      if (resume === 'commit') j.head = expected
      else {
        await refresh()
        save('commit')
        const created = await request(transport, 'git/commits', payload)
        object(created)
        sha(created.sha)
        j.head = created.sha
      }
    }
    await verifyCommit(transport, a, j.head)
    if (!ref) {
      ensure(resume !== 'branch')
      await refresh()
      save('branch')
      await request(transport, 'git/refs', { ref: `refs/heads/${a.branch}`, sha: j.head })
    }
    ensure(await branch(transport, a) === j.head)
    if (!existing.length) {
      ensure(resume !== 'draft' && resume !== 'published')
      await refresh()
      ensure(!(await pulls()).length && await branch(transport, a) === j.head)
      save('draft')
      const created = await request(transport, 'pulls', { base: 'main', head: a.branch, draft: true,
        title: `NightFix: repair diagnostic boundary (#${a.target.issue.number})`, body: body(a), maintainer_can_modify: false })
      j.pr = checkDraft(created, a, j)
    } else j.pr = checkDraft(existing[0], a, j)
    checkDraft(await request(transport, `pulls/${j.pr}`), a, j)
    if (resume !== 'published') save('published')
    return { ...binding(a), pr: j.pr, head: j.head, status: 'draft', remoteSonar: 'unverified' }
  })
}

export async function checks(transport: typeof fetch, head: string, signal: AbortSignal) {
  const runs = await get(`${api}/commits/${head}/check-runs?per_page=100`, transport, signal)
  const status = await get(`${api}/commits/${head}/status?per_page=100`, transport, signal)
  ensure(Array.isArray(runs.check_runs) && runs.total_count === runs.check_runs.length &&
    Array.isArray(status.statuses) && status.total_count === status.statuses.length && status.sha === head)
  return runs.check_runs.length + status.statuses.length > 0 &&
    runs.check_runs.every(row => row.head_sha === head && row.status === 'completed' && row.conclusion === 'success') &&
    (!status.statuses.length || (status.state === 'success' && status.statuses.every(row => row.state === 'success')))
}

export function remote(ctx: Context, id: string, digest: string) {
  return approved(ctx, id, digest, async a => {
    const j = load(a)
    ensure(j?.phase === 'published' && j.pr && j.head)
    const target = { ...binding(a), pr: j.pr, head: j.head }
    const path = join(a.dir, 'remote.json')
    atomic(path, JSON.stringify({ ...target, status: 'blocked' }) + '\n')
    const signal = AbortSignal.timeout(90_000)
    await current(ctx.repo, a.target, ctx.transport, signal)
    await verifyCommit(ctx.transport, a, j.head)
    ensure(await branch(ctx.transport, a) === j.head)
    const gate = await checkPr(j.pr, ctx.transport, data => checkDraft(data, a, j))
    let status: string = gate.status
    if (gate.status === 'gate_ok') {
      ensure(gate.headSha === j.head && gate.repository === repository && gate.pr === j.pr)
      const ok = await checks(ctx.transport, j.head, signal)
      ensure(await branch(ctx.transport, a) === j.head)
      checkDraft(await request(ctx.transport, `pulls/${j.pr}`), a, j)
      status = ok ? 'remote_verified' : 'checks_blocked'
    }
    const result = { ...target, status, guardian: gate.status }
    atomic(path, JSON.stringify(result) + '\n')
    return result
  })
}
