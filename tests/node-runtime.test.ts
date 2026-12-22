import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('login shell with an older Node uses the installed pinned version only inside verification',t=>{
  const dir=mkdtempSync(join(tmpdir(),'nightfix node '))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const pin=readFileSync('.nvmrc','utf8').trim()
  const bin=join(dir,'versions','node','v'+pin,'bin')
  mkdirSync(bin,{recursive:true})
  symlinkSync(process.execPath,join(bin,'node'))
  writeFileSync(join(dir,'node'),'#!/bin/sh\necho 25.3.0\n',{mode:0o700})
  const path=process.env.PATH
  const result=execFileSync('/bin/bash',['-c','set -eu; source scripts/node-runtime.sh; node -p process.versions.node'],{
    env:{NVM_DIR:dir,PATH:dir+':/usr/bin:/bin'},encoding:'utf8'
  })
  assert.ok(result.includes(bin))
  assert.equal(result.trim().split('\n').at(-1),pin)
  assert.equal(process.env.PATH,path)
})
