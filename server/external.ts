import {execFileSync,spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ensure,hash} from '../scripts/omega-tirion/storage.ts'
import {answer} from './answer.ts'

export function git(root:string,...args:string[]){
  return execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],{
    cwd:root,encoding:'utf8',timeout:10000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']
  })
}
export type Example={args:[number,number],expected:number}
export type Issue={number:number,file:string,examples:Example[]}
export function issue(number:number,body:string):Issue{
  ensure(Number.isSafeInteger(number)&&number>0&&body.length<=3000)
  const {file,examples}=JSON.parse(body)
  ensure(typeof file==='string' && /^(?:src\/)?[a-zA-Z][\w-]{0,60}\.(?:mjs|js|ts)$/.test(file))
  ensure(Array.isArray(examples)&&examples.length>=2&&examples.length<=12)
  return {number,file,examples:examples.map(({args,expected})=>{
    ensure(Array.isArray(args)&&args.length===2&&[...args,expected].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=1000000))
    return {args:[args[0],args[1]],expected}
  })}
}

// Accept only single, pure numeric functions. No imports, calls or top-level statements.
export function inspect(root:string,revision:string,item:Issue){
  ensure(git(root,'rev-parse','HEAD').trim()===revision && /^[a-f0-9]{40}$/.test(revision))
  ensure(git(root,'ls-tree',revision,'--',item.file).startsWith('100644 blob '))
  const source=git(root,'show',revision+':'+item.file)
  ensure(source.length<512)
  const match=/^export function ([A-Za-z]\w*)\(([a-z])(?:: number)?, ?([a-z])(?:: number)?\)(?:: number)? ?\{\s*return (\2) ([-+*/%]) (\3);?\s*\}\s*$/.exec(source)
  ensure(match && match[2]!==match[3])
  const name=match[1]
  ensure(!['test','assert'].includes(name))
  const regression=(i:number)=>{
    const e=item.examples[i]
    ensure(e)
    return "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { "+name+" } from '../"+item.file+"'\ntest('regression',()=>assert.equal("+name+"("+e.args.join(', ')+"), "+e.expected+"))\n"
  }
  return {source,regression,op:match[5]}
}

export async function ask(task:string,signal:AbortSignal){
  const temp=mkdtempSync(join(tmpdir(),'nightfix-agent-'))
  try{return await answer(temp,task,signal)}
  finally{rmSync(temp,{recursive:true,force:true})}
}

function verify(root:string,test:string,red:boolean){
  const file=join(root,'tests/nightfix.test.mjs')
  writeFileSync(file,test)
  const proc=spawnSync(process.execPath,['--max-old-space-size=96','--test-reporter=tap',file],{
    cwd:root,env:{},timeout:5000,maxBuffer:65536,encoding:'utf8'})
  ensure(!proc.error && proc.status===(red?1:0) && proc.stdout.includes('# tests 1') &&
    proc.stdout.includes(red?'not ok 1 - regression':'ok 1 - regression') &&
    (!red || proc.stdout.includes('ERR_ASSERTION')))
  ensure(readFileSync(file,'utf8')===test)
}

export function guardian(root:string,revision:string,item:Issue,index:number,operator?:string){
  const {source,regression,op}=inspect(root,revision,item)
  const dir=mkdtempSync(join(tmpdir(),'nightfix-check-'))
  try{
    mkdirSync(join(dir,'src'))
    mkdirSync(join(dir,'tests'))
    const path=join(dir,item.file)
    writeFileSync(path,source)
    const test=regression(index)
    verify(dir,test,true)
    if(!operator) return {testHash:hash(test),patch:''}
    ensure(/^[-+*/%]$/.test(operator)&&operator!==op)
    const edited=source.replace(' '+op+' ',' '+operator+' ')
    writeFileSync(path,edited)
    verify(dir,test,false)
    for(let i=0;i<item.examples.length;i++) if(i!==index) verify(dir,regression(i),false)
    ensure(readFileSync(path,'utf8')===edited)
    writeFileSync(join(dir,'tests/nightfix.test.mjs'),test)
    // Generate a portable patch without checking out or running target hooks.
    git(dir,'init','-q')
    writeFileSync(path,source)
    git(dir,'add','--',item.file)
    writeFileSync(path,edited)
    git(dir,'add','-N','tests/nightfix.test.mjs')
    const patch=git(dir,'diff','--no-ext-diff','--no-textconv','--binary')
    ensure(patch.includes('diff --git')&&!git(root,'ls-tree',revision,'--','tests/nightfix.test.mjs'))
    return {testHash:hash(test),patch}
  }finally{rmSync(dir,{recursive:true,force:true})}
}
