import {ensure} from '../scripts/omega-tirion/storage.ts'

export function selectedRepo(input:unknown,configured?:string){
  if(input===undefined||input==='') return configured
  ensure(typeof input==='string' && input.length<=180)
  const match=/^https:\/\/github\.com\/([a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+)\/?$/.exec(input)
  ensure(match)
  const repo=match[1].replace(/\.git$/,'')
  ensure(!repo.endsWith('/.')&&!repo.endsWith('/..')&&!repo.endsWith('/'))
  ensure(!configured||configured===repo)
  return repo
}

export function requireLocalAccount(action:unknown,consent:unknown,enabled:string|undefined){
  if(action==='cancel') return
  ensure((action==='start'||action==='resume') && enabled==='1' && consent===true)
}
