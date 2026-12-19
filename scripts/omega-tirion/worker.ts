import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { CommandSubagentRunner, InMemorySubagentSessionStore, LocalSandbox, SubagentSupervisor } from '@future-agi/omega-core'
import { DemoFailure, type Journal } from './evidence.ts'

// Keep the raw CLI aggregate inside the process. Diagnostics are selected, not copied.
export function diagnose(text: string) {
  if (/not logged in|not signed in|sign in required|login required/i.test(text)) return 'Tirion provider sign-in required'
  if (/(?<!\d)401(?!\d)|unauthorized|invalid[_ ]api[_ ]key|invalid_grant/i.test(text)) return 'Tirion provider rejected authentication'
  if (/403|forbidden/i.test(text)) return 'Tirion provider refused access (403)'
  if (/429|rate.limit|quota exceeded/i.test(text)) return 'Tirion provider rate or quota limit'
  if (/operation not permitted|permission denied|EACCES|EPERM/i.test(text)) return 'OS denied Tirion access'
  if (/credential|missing.*api.key|authentication|token expired/i.test(text)) return 'Tirion credential unavailable or expired'
  if (/permission_fail|fail_on_ask/i.test(text)) return 'Tirion required interactive approval'
  if (/ENOENT|not found/i.test(text)) return 'Tirion executable or required file not found'
  if (/connection_lost/i.test(text)) return 'Tirion lost provider connection'
  if (/timed_out|timeout/i.test(text)) return 'Tirion timed out'
  return 'Tirion did not return a successful model result'
}

export class TirionWorker {
  private supervisor = new SubagentSupervisor({
    runner: new CommandSubagentRunner(), store: new InMemorySubagentSessionStore(), maxConcurrent: 1
  })
  private runId: string
  private journal?: Journal
  private signal: AbortSignal
  // A stand-alone run ID has no recovery journal and never authorizes a retry.
  constructor(run: Journal | string, signal: AbortSignal) {
    this.runId = typeof run === 'string' ? run : run.runId
    if (typeof run !== 'string') this.journal = run
    this.signal = signal
  }

  dispose() { this.supervisor.dispose() }

  async run(root: string, task: string, unchanged?: () => boolean, challenge?: string) {
    const local = join(homedir(), '.local', 'bin', 'tirion')
    const seconds = challenge ? 60 : 150
    const timeoutMs = (seconds + 10) * 1000
    const tools = challenge ? ['--deny-tool', '*'] : ['--allow-tool', 'read_slice', '--allow-tool', 'apply_patch', '--allow-tool', 'write_file']
    const sandbox = new LocalSandbox({ mode: 'local', root, inheritEnv: false, timeoutMs, maxOutputBytes: 512 * 1024 })
    try {
      for (let attempt = 1; ; attempt++) {
        this.signal.throwIfAborted()
        this.journal?.event('worker.dispatch', { attempt })
        const session = await this.supervisor.start({
          task, sandbox, signal: this.signal, traceValueFree: true,
          parent: { agentId: 'nightfix-lead', runId: this.runId },
          profile: {
            id: 'tirion', name: 'Tirion', runtime: 'code-agent', timeoutMs,
            command: existsSync(local) ? local : 'tirion',
            args: ['--prompt', '-', '--format', 'result-json', '--quiet', '--ephemeral',
              '--access', 'workspace', '--shell-sandbox', 'required', '--mode', challenge ? 'ask' : 'build',
              '--prompt-permission-mode', 'fail-on-ask', '--no-subagents', '--no-memory-auto-save',
              '--max-model-requests', challenge ? '2' : '8', '--timeout', String(seconds), ...tools],
            env: process.env.TIRION_HOME ? { TIRION_HOME: process.env.TIRION_HOME } : {}
          }
        })
        const sessionId = session.id
        this.journal?.event('worker.started', { sessionId, attempt, timeoutMs })
        const { result, status, error } = await this.supervisor.wait(sessionId)
        let reply
        try { reply = JSON.parse(result?.stdout ?? '') } catch { /* CLI startup failures may have no JSON */ }
        const modelSteps = Number.isSafeInteger(reply?.model_steps) ? reply.model_steps : 0
        const details = { sessionId, attempt, status, exitCode: result?.exitCode ?? null,
          durationMs: result?.durationMs ?? 0, modelSteps }
        this.journal?.event('worker.finished', details)
        if (status === 'succeeded' && result?.exitCode === 0 && reply?.exit_code === 0 &&
            reply.outcome?.status === 'completed' && modelSteps > 0) {
          if (challenge && reply.final_text?.trim() !== challenge) throw new DemoFailure('Tirion challenge mismatch')
          return details
        }
        if (this.journal && attempt === 1 && result?.exitCode === 75 && reply?.exit_classification === 'connection_lost' && unchanged?.()) {
          this.journal.retry()
          await delay(1000, undefined, { signal: this.signal })
          continue
        }
        throw new DemoFailure(diagnose([error, status, result?.stderr, reply?.error, reply?.exit_classification].join(' ')))
      }
    } finally {
      await sandbox.dispose()
    }
  }
}
