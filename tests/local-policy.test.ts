import test from 'node:test'
import assert from 'node:assert/strict'
import {requireLocalAccount,selectedRepo} from '../server/local-policy.ts'

test('model work requires local server opt-in and explicit approval on start and resume',()=>{
  for(const action of ['start','resume']){
    for(const flag of [undefined,'0','true'])assert.throws(()=>requireLocalAccount(action,true,flag))
    for(const consent of [undefined,false,'true',1])assert.throws(()=>requireLocalAccount(action,consent,'1'))
    requireLocalAccount(action,true,'1')
  }
  requireLocalAccount('cancel',false,undefined)
  assert.throws(()=>requireLocalAccount('retry',true,'1'))
})

test('repository URL cannot override the configured project or include secrets',()=>{
  assert.equal(selectedRepo('https://github.com/team/project.git/'),'team/project')
  assert.equal(selectedRepo('','team/project'),'team/project')
  for(const value of ['https://github.com/other/project','https://token@github.com/team/project','https://github.com/team/project?token=example','file:///private','https://github.com/team/..'])
    assert.throws(()=>selectedRepo(value,'team/project'))
})
