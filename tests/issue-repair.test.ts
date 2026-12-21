import assert from 'node:assert/strict'
import {test,type TestContext} from 'node:test'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {api} from '../scripts/orchestration/github/scout.ts'
import {git,issue,plan} from '../scripts/orchestration/issue/plan.ts'
import {edit,validateTest} from '../scripts/orchestration/issue/check.ts'
import {preview} from '../scripts/orchestration/issue/run.ts'

const cases=[
  {number:101,path:'src/pages.ts',title:'pages rounds down on a partial page',fn:'pages',
    source:'export function pages(n:number) { return Math.floor(n/10) }',before:'Math.floor',after:'Math.ceil',input:'11',expected:'2'},
  {number:250,path:'server/slug.ts',title:'slug forgets lowercase',fn:'slug',
    source:'export const slug = (text:string) => text.trim()',before:'text.trim()',after:'text.trim().toLowerCase()',input:'" AbC "',expected:'"abc"'}
]
function transport(c=cases[0],override={}):typeof fetch {
  return async(url,init)=>{
    assert.equal(url,api+'/issues/'+c.number)
    assert.equal(init?.method,'GET')
    return Response.json({number:c.number,repository_url:api,state:'open',labels:[{name:'bug'}],
      author_association:'OWNER',title:c.title,body:'Incorrect result for '+c.input,updated_at:'2026-12-20T00:00:00Z',...override})
  }
}
function fixture(t:TestContext) {
  const repo=mkdtempSync(join(tmpdir(),'nf-issue-'))
  t.after(()=>rmSync(repo,{recursive:true,force:true}))
  git(repo,'init','-q')
  for(const c of cases){
    mkdirSync(join(repo,c.path.split('/')[0]))
    writeFileSync(join(repo,c.path),c.source+'\n')
  }
  git(repo,'add','src','server')
  git(repo,'-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','test')
  symlinkSync(resolve('node_modules'),join(repo,'node_modules'))
  return {repo,base:git(repo,'rev-parse','HEAD').trim()}
}
const signal=new AbortController().signal
type Dispatch=NonNullable<Parameters<typeof preview>[4]>
function simulated(c:typeof cases[number],seen:string[],fault=''):Dispatch {
  return async(role,root)=>{
    seen.push(role)
    if(role==='detective')writeFileSync(join(root,'diagnosis.json'),JSON.stringify({path:fault==='path'?'../outside':c.path,cause:c.title}))
    if(role==='reproducer')writeFileSync(join(root,'regression.ts'),`import test from 'node:test'
import assert from 'node:assert/strict'
import { ${c.fn} } from '../${c.path}'
test('boundary',()=>{ ${fault==='throw'?"throw new Error('setup')":'assert.equal('+c.fn+'('+c.input+'), '+c.expected+')'} })
`)
    if(role==='surgeon'){
      if(fault==='tamper')writeFileSync(join(root,'regression.ts'),'')
      writeFileSync(join(root,'changes.json'),JSON.stringify([{before:c.before,after:c.after}]))
    }
    return {sessionId:'fake-'+role,modelSteps:1}
  }
}
for(const c of cases)test('issue preview produces an applicable patch for '+c.path,async t=>{
  const {repo,base}=fixture(t), fetcher=transport(c)
  const p=plan(repo,base,await issue(c.number,fetcher,signal))
  assert.equal(p.summary.candidates[0].path,c.path)
  const seen:string[]=[]
  const result=await preview(repo,p,p.summary.pin,fetcher,simulated(c,seen))
  assert.equal(result.mode,'simulated')
  assert.deepEqual(seen,['detective','reproducer','surgeon'])
  const dir=join(repo,'.data/issue-repair',result.runId)
  git(repo,'apply','--check',join(dir,'candidate.diff'))
  assert.equal(git(repo,'diff','HEAD'),'')
  const receipt=JSON.parse(readFileSync(join(dir,'receipt.json'),'utf8'))
  assert.equal(receipt.events.at(-1).stage,'review')
  assert.equal(receipt.events.find((e:{stage:string})=>e.stage==='red').testHash,receipt.events.at(-1).testHash)
})
test('exclude unapproved GitHub input and unexpected edits',async()=>{
  for(const row of [{pull_request:{}},{author_association:'NONE'},{state:'closed'},{labels:[]},{repository_url:'elsewhere'}]){
    await assert.rejects(issue(101,transport(cases[0],row),signal))
  }
  assert.throws(()=>edit('abcabc',[{before:'abc',after:'x'}]))
  assert.throws(()=>edit('abc',[{before:'ab',after:'x'},{before:'bc',after:'y'}]))
  assert.throws(()=>edit('abc',[{before:'abc',after:"import fs from 'node:fs'"}]))
  assert.throws(()=>validateTest("import {exec} from 'node:child_process'",'src/pages.ts'))
})
test('stale pin and noncandidate path cannot authorize a repair',async t=>{
  const {repo,base}=fixture(t), p=plan(repo,base,await issue(101,transport(),signal))
  const seen:string[]=[], worker=simulated(cases[0],seen,'path')
  await assert.rejects(preview(repo,p,'unapproved',transport(),worker),/Stale/)
  assert.equal(seen.length,0)
  await assert.rejects(preview(repo,p,p.summary.pin,transport(),worker),/diagnosis/)
  assert.deepEqual(seen,['detective'])
})
for(const fault of ['throw','tamper','stale'] as const)test('blocked preview: '+fault,async t=>{
  const {repo,base}=fixture(t), p=plan(repo,base,await issue(101,transport(),signal))
  const seen:string[]=[]
  const fetcher=fault==='stale'?transport(cases[0],{body:'changed'}):transport()
  await assert.rejects(preview(repo,p,p.summary.pin,fetcher,simulated(cases[0],seen,fault)),
    {throw:/assertion/,tamper:/modified/,stale:/Issue changed/}[fault])
  if(fault==='throw')assert.ok(!seen.includes('surgeon'))
  assert.equal(git(repo,'diff','HEAD'),'')
})

test('ranking uses committed source and excludes untracked and private files',async t=>{
  const {repo,base}=fixture(t)
  const ticket=await issue(101,transport(),signal)
  const p=plan(repo,base,ticket)
  writeFileSync(join(repo,'src/pages.ts'),'uncommitted')
  writeFileSync(join(repo,'src/pages-secret.ts'),'private')
  writeFileSync(join(repo,'.env'),'private')
  const second=plan(repo,base,ticket)
  assert.deepEqual(second,p)
  assert.notEqual(plan(repo,base,{...ticket,body:'new evidence'}).summary.pin,p.summary.pin)
  assert.doesNotMatch(JSON.stringify(p.summary),/Incorrect result|uncommitted|private/)
})

test('only an unchanged final CLI guard can retain existing process access', () => {
  const body = 'export const answer = 0'
  const cli = 'if (import.meta.main) { process.exitCode = 1 }'
  const source = body + '\n' + cli
  const change = [{ before: '0', after: '2' }]
  assert.equal(edit(source, change), 'export const answer = 2\n' + cli)
  assert.throws(() => edit(source, [{before:'1',after:'2'}]))
  assert.throws(() => edit(source, [{before:'import.meta.main',after:'true'}]))
  assert.throws(() => edit(source, [{before:'0',after:'process.pid'}]))
  assert.throws(() => edit(body, [{before:'0',after:'2\n'+cli}]))
  assert.throws(() => validateTest(cli, 'src/pages.ts'))
})
