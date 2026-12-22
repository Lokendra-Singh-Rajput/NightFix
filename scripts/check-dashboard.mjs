import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {createServer,preview} from 'vite'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const browser=await chromium.launch({channel:'chrome'})
const fixture=mkdtempSync(join(tmpdir(),'nf-ui-'))
async function check(width,base,local){
  const page=await browser.newPage({viewport:{width,height:850}})
  page.setDefaultTimeout(10000)
  const errors=[]
  const actions=[]
  page.on('request',request=>{
    if(new URL(request.url()).pathname==='/api/workspace' && request.method()==='POST'){
      actions.push(request.postDataJSON().action)
    }
  })
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto(base)
  const nav=page.getByRole('navigation',{name:'Dashboard'})
  for(const [link,title] of [['Overview','Morning brief'],['Repairs','Issue repairs'],['Night runs','Night runs'],['Recovery','Recovery'],['Quality gates','Quality gates']]){
    await nav.getByRole('link',{name:link,exact:true}).click()
    await page.getByRole('heading',{name:title,exact:true,level:1}).waitFor()
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),link+' overflow at '+width)
  }
  const tab=nav.getByRole('link',{name:'Local',exact:true})
  assert.equal(await tab.count(),local?1:0)
  if(local){
    await tab.click()
    await page.getByPlaceholder('https://github.com/owner/repository').waitFor()
    await page.getByRole('button',{name:'Connect configured checkout'}).click()
    await page.getByRole('radio').check()
    await page.getByText('(3, 2) → 5',{exact:false}).waitFor()
    await page.getByText('Preview only.',{exact:false}).waitFor()
    assert(await page.getByRole('button',{name:'Start night shift'}).isDisabled())
  }
  if(!local){
    await nav.getByRole('link',{name:'Overview',exact:true}).click()
    const guide=page.getByRole('link',{name:/Run locally/})
    assert.equal(await guide.getAttribute('href'),'https://github.com/Lokendra-Singh-Rajput/NightFix/blob/main/docs/WORKSPACE.md')
  }
  assert.deepEqual(actions,local?['connect']:[])
  assert.deepEqual(errors,[])
  await page.close()
  console.log(width,local?'local':'recorded','OK')
}
try{
  process.env.NIGHTFIX_PAGES='1'
  const staticSite=await preview({preview:{host:'127.0.0.1',port:4191,strictPort:true}})
  try{
    for(const width of [390,1440])await check(width,staticSite.resolvedUrls.local[0],false)
  }finally{await staticSite.close()}
  delete process.env.NIGHTFIX_PAGES
  process.env.NODE_ENV='development'
  const git=(...args)=>execFileSync('/usr/bin/git',args,{cwd:fixture})
  git('init','-q')
  writeFileSync(join(fixture,'sum.mjs'),'export function sum(a, b) { return a - b }\n')
  writeFileSync(join(fixture,'case.json'),JSON.stringify({file:'sum.mjs',examples:[{args:[3,2],expected:5},{args:[4,1],expected:5}]}))
  git('add','sum.mjs','case.json')
  git('-c','user.name=Fixture','-c','user.email=test@example.org','commit','-qm','UI fixture')
  process.env.NIGHTFIX_ROOT=fixture
  process.env.NIGHTFIX_CASE=join(fixture,'case.json')
  const development=await createServer({server:{host:'127.0.0.1',port:5191,strictPort:true}})
  try{
    await development.listen()
    for(const width of [390,1440])await check(width,development.resolvedUrls.local[0],true)
  }finally{await development.close()}
}finally{
  await browser.close()
  rmSync(fixture,{recursive:true,force:true})
}
