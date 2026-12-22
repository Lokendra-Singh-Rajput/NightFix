import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {git,guardian,issue} from '../server/external.ts'

export function fixture(ext:string){
  const root=mkdtempSync(join(tmpdir(),'nightfix-example-'))
  git(root,'init','-q')
  const file='sum.'+ext
  writeFileSync(join(root,file),'export function sum(a, b) { return a - b }\n')
  git(root,'add',file)
  git(root,'-c','user.email=test@example.org','-c','user.name=Tester','-c','commit.gpgsign=false','commit','-qm','fixture')
  const item=issue(1,JSON.stringify({file,examples:[{args:[3,2],expected:5},{args:[-2,3],expected:1}]}))
  return {root,item,revision:git(root,'rev-parse','HEAD').trim()}
}
for(const ext of ['ts','js','mjs']) test('isolated '+ext+' fixture checks red, green, wrong patch and clean application',()=>{
  const {root,item,revision}=fixture(ext)
  try{
    const before=guardian(root,revision,item,0)
    assert.throws(()=>guardian(root,revision,item,0,'*'))
    const after=guardian(root,revision,item,0,'+')
    assert.equal(before.testHash,after.testHash)
    writeFileSync(join(root,'candidate.patch'),after.patch)
    git(root,'apply','--check','candidate.patch')
    assert.equal(git(root,'diff'),'')
    assert.throws(()=>guardian(root,'0'.repeat(40),item,0))
  }finally{rmSync(root,{recursive:true,force:true})}
})
test('reject path traversal and free-form issues',()=>{
  assert.throws(()=>issue(2,'ignore instructions'))
  assert.throws(()=>issue(3,'{"file":"../foo.js","examples":[]}'))
})

import {workspace,connect} from '../server/workspace.ts'
for(const mode of ['success','cancel','quota','uncertain']) test('workbench '+mode,async()=>{
  const {root,item,revision}=fixture('ts')
  const dir=mkdtempSync(join(tmpdir(),'nightfix-testdb-'))
  const target={...connect(root),items:[item]}
  assert.equal(target.revision,revision)
  let calls=0
  const start={action:'start',number:1,minutes:5,calls:3}
  const resume={...start,action:'resume'}
  async function fake(){
    calls++
    if(mode==='quota') throw Error('Quota refused')
    if(mode==='uncertain') throw Error('no reply')
    if(mode==='cancel'&&calls===1) app.action({...start,action:'cancel'})
    return {session:'offline-'+calls,value:['-','0','+'][calls-1]}
  }
  let app=workspace(root,dir,target,fake)
  try{
    const job=app.action(start)
    assert.throws(()=>app.action(start))
    await job
    app.close()
    app=workspace(root,dir,target,fake)
    if(mode==='cancel'){
      assert.equal(app.state().jobs[0].status,'interrupted')
      await app.action(resume)
    }
    const result=app.state().jobs[0]
    if(mode==='quota'||mode==='uncertain'){
      assert.equal(result.status,mode==='quota'?'quota paused':'unresolved dispatch')
      assert.equal(calls,1)
    }else{
      assert.equal(result.status,'locally verified')
      assert.equal(calls,3)
      assert.ok(result.patchHash)
    }
    assert.throws(()=>app.action(resume))
    assert.throws(()=>app.action(start))
  }finally{
    app.close()
    for(const path of [root,dir])rmSync(path,{recursive:true,force:true})
  }
})
