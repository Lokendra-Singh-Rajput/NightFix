import {fileURLToPath} from 'node:url'
import {ensure,reportFailure} from '../../omega-tirion/storage.ts'
import {git,issue,plan} from './plan.ts'
import {preview} from './run.ts'

export async function main(args:string[]) {
  const [action,flag,id,confirm,pin]=args
  ensure(flag==='--issue' && /^[1-9]\d*$/.test(id) &&
    ((action==='plan' && args.length===3) ||
     (action==='preview' && args.length===5 && confirm==='--pin' && /^[a-f0-9]{64}$/.test(pin))),
    'Use plan --issue NUMBER or preview --issue NUMBER --pin HASH')
  const repo=fileURLToPath(new URL('../../../',import.meta.url))
  const base=git(repo,'rev-parse','HEAD').trim()
  const p=plan(repo,base,await issue(Number(id),fetch,AbortSignal.timeout(15000)))
  if(action==='plan')return p.summary
  return preview(repo,p,pin,fetch)
}
if(import.meta.main)main(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result,null,2))).catch(reportFailure)
