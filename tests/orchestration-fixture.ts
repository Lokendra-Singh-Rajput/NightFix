import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { LocalSandbox } from '@future-agi/omega-core'
import { original, regression, source } from '../scripts/omega-tirion/fixture.ts'
import { runWorkflow } from '../scripts/orchestration/index.ts'

export const code = `import test from 'node:test'
import assert from 'node:assert/strict'
import { inclusiveDays } from './days.ts'
test('same day', () => { assert.equal(inclusiveDays(4, 4), 1) })
`
export const fixed = original.replace('end - start', 'end - start + 1')
export const bug = { state: 'open', number: 964217, title: 'private-marker $(ignore) inclusiveDays',
  labels: ['bug', 'private-label'], body: 'private-body' }

// Both processes install this before touching the runner. Only the final command boundary is intercepted.
export function intercept(tracker: typeof mock, repair = fixed, onCall?: () => void) {
  const network = tracker.method(globalThis, 'fetch', async () => assert.fail('Unexpected network request'))
  const calls: string[] = []
  let active = 0
  tracker.method(LocalSandbox.prototype, 'run', async function (this: LocalSandbox, command: Parameters<LocalSandbox['run']>[0]) {
    active++
    try {
      const prompt = String(command.stdin)
      const stage = prompt.includes('Create only days.test.ts') ? 'reproducer' : 'surgeon'
      calls.push(stage)
      assert.match(command.command, /(^|\/)tirion$/)
      assert.match(command.args!.join(' '), /--shell-sandbox required .*--no-subagents .*--timeout 150 --allow-tool read_slice --allow-tool apply_patch --allow-tool write_file$/)
      assert.equal(command.timeoutMs, 160_000)
      assert.doesNotMatch(prompt + JSON.stringify(command.args), /private-|964217|ignore/)
      assert.equal(await this.readFile(source), original)
      if (stage === 'reproducer') {
        assert.deepEqual(await this.listFiles('.'), [source])
        await this.writeFile(regression, code)
      } else {
        assert.equal(await this.readFile(regression), code)
        await this.writeFile(source, repair)
      }
      onCall?.()
      const stdout = JSON.stringify({ exit_code: 0, model_steps: 2, outcome: { status: 'completed' }, final_text: 'private-transcript' })
      return { exitCode: 0, timedOut: false, stdout, stderr: 'private-stderr' }
    } finally { active-- }
  })
  return { calls, network, get active() { return active } }
}

if (import.meta.main) {
  assert.ok(process.send && process.connected)
  const workers = intercept(mock)
  await runWorkflow(process.argv[2], {
    async afterCheckpoint(stage, runId) {
      if (stage !== 'reproducer') return
      assert.deepEqual(workers.calls, ['reproducer'])
      assert.equal(workers.network.mock.callCount(), 0)
      assert.equal(workers.active, 0)
      process.send!({ runId, calls: workers.calls, active: workers.active })
      await new Promise<never>((_, reject) => {
        const timeout = setTimeout(() => reject(new Error('Test barrier expired')), 15_000)
        process.once('disconnect', () => { clearTimeout(timeout); reject(new Error('Test parent gone')) })
      })
    }
  })
  process.exitCode = 1 // only termination by the parent at the barrier is a successful drill
}
