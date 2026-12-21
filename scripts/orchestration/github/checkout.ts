import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { ensure, hash, read } from '../../omega-tirion/storage.ts'
import { anchor, checks, contract, source, validateBase, validateEdit, validateTest, type CaseId } from './contract.ts'
import { positive, sha, type Selection } from './scout.ts'

export type Pin = { issue: Selection, base: string, tree: string, blob: string, testsBlob: string }

function isolated(cwd: string, extra: object) {
  return { cwd, encoding: 'utf8' as const,
    maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: realpathSync(tmpdir()), npm_config_offline: 'true',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', ...extra } }
}

function command(cwd: string, program: string, args: string[], extra = {}, status = 0, timeout = 120_000) {
  const result = spawnSync(program, args, { ...isolated(cwd, extra), timeout, killSignal: 'SIGKILL' })
  ensure(!result.error && !result.signal && result.status === status, `Isolated ${program} failed (${result.status})`)
  return result.stdout
}

// execFile's signal option can reject before the child has closed. Keep ownership
// of the checkout through close, and never propagate command output on failure.
async function checkedCommand(signal: AbortSignal, cwd: string, program: string, args: string[], extra = {}, timeout = 120_000) {
  signal.throwIfAborted()
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(program, args, { ...isolated(cwd, extra), timeout, killSignal: 'SIGKILL' }, (error, stdout) => {
      clearTimeout(force)
      signal.removeEventListener('abort', cancel)
      if (error || signal.aborted) reject(new Error('Isolated verification stopped'))
      else resolve(stdout)
    })
    let force: NodeJS.Timeout | undefined
    function cancel() {
      // Give the test runner/npm a chance to shut down their own children.
      child.kill('SIGTERM')
      force = setTimeout(() => child.kill('SIGKILL'), 2_000)
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
  signal.throwIfAborted()
  return output
}

export function cleanHead(repo: string, expected?: string) {
  const git = (...args: string[]) => command(repo, 'git', ['--no-optional-locks', ...args]).trim()
  const base = git('rev-parse', 'HEAD')
  sha(base)
  ensure((expected === undefined || expected === base) && !git('status', '--porcelain', '--untracked-files=normal'), 'Stale or dirty local checkout')
  return base
}

export function local(repo: string, issue: Selection, base: string) {
  sha(base)
  cleanHead(repo, base)
  return pin(repo, issue, base, command(repo, 'git', ['rev-parse', `${base}^{tree}`]).trim())
}

export function restorePin(repo: string, p: Pin) {
  const { issue, base, tree } = p
  const { caseId } = issue
  contract(caseId)
  if ('mode' in issue) {
    ensure(typeof caseId !== 'number')
    return pin(repo, { mode: 'local', caseId }, base, tree)
  }
  const { number, updated } = issue
  positive(number)
  ensure(typeof updated === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(updated))
  return pin(repo, { number, updated, caseId }, base, tree)
}

export function pin(repo: string, issue: Selection, base: string, tree: string): Pin {
  sha(base)
  sha(tree)
  const git = (...args: string[]) => command(repo, 'git', args).trim()
  const rows = git('ls-tree', tree, '--', source, anchor).split('\n')
  ensure(rows.length === 2)
  const [blob, testsBlob] = rows.map((row, index) => {
    const match = /^100644 blob ([a-f0-9]{40})\t(.+)$/.exec(row)
    ensure(match && match[2] === [source, anchor][index])
    return match[1]
  })
  sha(blob)
  sha(testsBlob)
  return { issue, base, tree, blob, testsBlob }
}

export function originalSource(repo: string, p: Pin) {
  sha(p.blob)
  sha(p.testsBlob)
  const original = command(repo, 'git', ['cat-file', 'blob', p.blob])
  validateBase(original, command(repo, 'git', ['cat-file', 'blob', p.testsBlob]), p.issue.caseId)
  return original
}

// A disposable Git index and object store. No developer worktree, hooks, refs or index writes.
export function checkout<T>(repo: string, p: Pin, action: (root: string, original: string, git: (...args: string[]) => string) => T) {
  ensure(same(pin(repo, p.issue, p.base, p.tree), p))
  const root = mkdtempSync(join(tmpdir(), 'nightfix-main-'))
  const cleanup = () => rmSync(root, { recursive: true, force: true })
  let result: T
  try {
    const objects = command(repo, 'git', ['rev-parse', '--path-format=absolute', '--git-path', 'objects']).trim()
    const git = (...args: string[]) => command(root, 'git', args, { GIT_ALTERNATE_OBJECT_DIRECTORIES: objects })
    git('init', '-q')
    git('read-tree', p.tree)
    const files = git('ls-files', '--stage', '-z').split('\0').slice(0, -1)
    ensure(files.every(row => /^100(644|755) [a-f0-9]{40} 0\t/.test(row)))
    git('checkout-index', '--all')
    const original = read(join(root, source))
    validateBase(original, read(join(root, anchor)), p.issue.caseId)
    ensure(!existsSync(join(root, contract(p.issue.caseId).regression)))
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir')
    result = action(root, original, git)
  } catch (error) {
    cleanup()
    throw error
  }
  if (result instanceof Promise) return result.finally(cleanup) as T
  cleanup()
  return result
}

function node(root: string, args: string[], status = 0) {
  return command(root, process.execPath, args, {}, status, 20_000)
}

export function diagnose(root: string, id: CaseId) {
  const { input, actual } = contract(id)
  const result = node(root, ['--input-type=module', '-e',
    `import { diagnose } from './${source}'; console.log(JSON.stringify(diagnose(${JSON.stringify(input)})))`])
  ensure(result === JSON.stringify(actual) + '\n', 'Already correct or unexpected classification')
}

function totals(tap: string, failures: number) {
  function count(key: string) {
    const rows = [...tap.matchAll(new RegExp(`^# ${key} (\\d+)$`, 'gm'))]
    ensure(rows.length === 1)
    return Number(rows[0][1])
  }
  const tests = count('tests')
  ensure(tests > 0 && count('pass') === tests - failures && count('fail') === failures &&
    ['skipped', 'todo', 'cancelled'].every(key => count(key) === 0))
  return tests
}

export function regression(root: string, id: CaseId, test: string, red: boolean) {
  const { regression, expected, actual } = contract(id)
  validateTest(id, test)
  const path = join(root, regression)
  if (!existsSync(path)) writeFileSync(path, test, { flag: 'wx' })
  ensure(read(path) === test)
  const tap = node(root, ['--test', '--test-reporter=tap', regression], Number(red))
  ensure(totals(tap, Number(red)) === 1 && read(path) === test)
  const lines = tap.split('\n')
  ensure(same(lines.filter(line => /^(?:not )?ok\b/.test(line)), [`${red ? 'not ' : ''}ok 1 - diagnostic boundary`]))
  if (red) {
    for (const [key, value] of Object.entries({ failureType: 'testCodeFailure', code: 'ERR_ASSERTION',
      name: 'AssertionError', expected, actual, operator: 'strictEqual' })) {
      ensure(same(lines.filter(line => line.startsWith(`  ${key}:`)), [`  ${key}: '${value}'`]))
    }
  }
}

export function repair(root: string, original: string, id: CaseId, test: string, edit: string) {
  const fixed = validateEdit(original, edit, id)
  writeFileSync(join(root, source), fixed)
  regression(root, id, test, false)
  node(root, ['--input-type=module', '-e', `import { diagnose } from './${source}';
    import assert from 'node:assert/strict';
    for (const [input, expected] of ${JSON.stringify(checks(id))}) assert.equal(diagnose(input), expected)`])
  return fixed
}

type Previous = { tree: string, source: string }
type Staged = { diff: string, tests: number, tree: string, patchHash: string, files: { path: string, content: string }[] }

// Reconstruct the approved index even for publication; never publish a saved working directory.
// Only the local Guardian supplies a signal for supervised, asynchronous project checks.
export function stage(repo: string, p: Pin, test: string, edit: string, verify: AbortSignal): Promise<Staged>
export function stage(repo: string, p: Pin, test: string, edit: string, verify?: boolean, previous?: Previous): Staged
export function stage(repo: string, p: Pin, test: string, edit: string, verify: boolean | AbortSignal = false,
  previous?: Previous) {
  return checkout(repo, p, (root, original, git) => {
    const id = p.issue.caseId
    const { regression: path } = contract(id)
    validateTest(id, test)
    const fixed = validateEdit(original, edit, id)
    if (verify) {
      regression(root, id, test, true)
      repair(root, original, id, test, edit)
      const scripts = JSON.parse(read(join(root, 'package.json'))).scripts
      ensure(scripts.test === 'node --test tests/*.test.ts' && scripts.build === 'tsc --noEmit && vite build')
      const suite = readdirSync(join(root, 'tests')).filter(name => name.endsWith('.test.ts')).map(name => `tests/${name}`)
      ensure(suite.includes(anchor) && suite.includes(path))
      // The full suite includes recovery and queue integration tests that can take nearly four minutes.
      const suiteTimeoutMs = 6 * 60_000
      const args = ['--test', '--test-reporter=tap', ...suite]
      const build: [string, string[], object] = ['npm', ['run', 'build'], {
        npm_config_logs_max: '0', npm_config_update_notifier: 'false', npm_config_cache: join(root, '.git/npm') }]
      function passed(tap: string) {
        const tests = totals(tap, 0)
        ensure(tests >= suite.length && /^ok \d+ - diagnostic boundary$/m.test(tap))
        return tests
      }
      if (verify !== true) {
        const signal = verify
        return checkedCommand(signal, root, process.execPath, args, {}, suiteTimeoutMs).then(async tap => {
          const tests = passed(tap)
          await checkedCommand(signal, root, ...build)
          signal.throwIfAborted()
          return finish(tests)
        })
      }
      const tests = passed(command(root, process.execPath, args, {}, 0, suiteTimeoutMs))
      command(root, ...build)
      return finish(tests)
    }
    writeFileSync(join(root, source), fixed)
    writeFileSync(join(root, path), test, { flag: 'wx' })
    return finish(0)

    function finish(tests: number) {
      ensure(read(join(root, source)) === fixed && read(join(root, path)) === test)
      git('add', '--', source, path)
      git('diff', '--cached', '--check', p.tree)
      ensure(!git('diff', '--name-only'), 'Tracked files changed')
      const extra = git('ls-files', '--others', '--exclude-standard', '--exclude=node_modules')
      ensure(!extra, 'Unexpected project files')
      ensure(git('diff', '--cached', '--name-status', p.tree) === `M\t${source}\nA\t${path}\n`)
      ensure(git('show', `:${source}`) === fixed && git('show', `:${path}`) === test)
      const tree = git('write-tree').trim()
      sha(tree)
      let from = p.tree
      if (previous) {
        // Recreate the approved parent in this disposable object store, never the developer index.
        writeFileSync(join(root, source), previous.source)
        git('add', '--', source)
        from = git('write-tree').trim()
        ensure(from === previous.tree && git('diff', '--name-status', from, tree) === `M\t${source}\n`)
        git('diff', '--check', from, tree)
      }
      const diff = previous ? git('diff', '--full-index', '--no-color', '--no-ext-diff', from, tree)
        : git('diff', '--cached', '--full-index', '--no-color', '--no-ext-diff', p.tree)
      ensure(diff.length > 0 && diff.length < 8192)
      return { diff, tests, tree, patchHash: hash(diff), files: [{ path: source, content: fixed }, { path, content: test }] }
    }
  })
}
