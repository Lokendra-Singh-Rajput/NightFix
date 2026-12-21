import {tirion} from './commands.ts'
import {randomUUID} from 'node:crypto'
import {CommandSubagentRunner,InMemorySubagentSessionStore,LocalSandbox,SubagentSupervisor} from '@future-agi/omega-core'
import {ensure} from '../scripts/omega-tirion/storage.ts'

// This profile only returns text. The model cannot access the target repository.
export async function answer(root:string,task:string,signal:AbortSignal){
  const supervisor=new SubagentSupervisor({runner:new CommandSubagentRunner(),store:new InMemorySubagentSessionStore(),maxConcurrent:1})
  const timeoutMs=70000
  const sandbox=new LocalSandbox({mode:'local',root,inheritEnv:false,timeoutMs,maxOutputBytes:65536})
  try{
    const session=await supervisor.start({task,sandbox,signal,traceValueFree:true,
      parent:{agentId:'nightfix-external',runId:randomUUID()},
      profile:{id:'tirion',name:'Tirion',runtime:'code-agent',timeoutMs,command:tirion,
        args:['--prompt','-','--format','result-json','--quiet','--ephemeral','--mode','ask','--access','workspace',
          '--shell-sandbox','required','--prompt-permission-mode','fail-on-ask','--no-subagents','--no-memory-auto-save',
          '--deny-tool','*','--max-model-requests','1','--timeout','60'],
        env:process.env.TIRION_HOME?{TIRION_HOME:process.env.TIRION_HOME}:{}}})
    const {result,status}=await supervisor.wait(session.id)
    const reply=JSON.parse(result?.stdout??'{}')
    if(/quota|rate.limit|429/i.test(String(reply.error))) throw Error('Quota refused')
    ensure(status==='succeeded'&&result?.exitCode===0&&reply.exit_code===0&&reply.outcome?.status==='completed'&&reply.model_steps===1)
    ensure(typeof reply.final_text==='string'&&reply.final_text.length<2048)
    return {value:reply.final_text.trim(),session:session.id}
  }finally{supervisor.dispose();await sandbox.dispose()}
}
