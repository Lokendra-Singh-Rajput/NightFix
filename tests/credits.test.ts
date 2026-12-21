import test from 'node:test'
import assert from 'node:assert/strict'
import {guard,type Balance,type Usage} from '../server/credits.ts'

test('credit gate persists all low limits before reset, verifies restoration and retains unknown holds',async()=>{
  const s:Balance={blocked:[],spent:1,limit:3,deadline:Date.now()+30000}
  const events:string[]=[]
  let data:Usage={tirion:9,omega:10,llm:0}
  const check=(reset?: (key:string)=>Promise<void>)=>guard(s,async()=>data,()=>events.push('saved'),reset,x=>events.push(x))
  await assert.rejects(check(),/paused/)
  assert.deepEqual(s.blocked,['tirion','llm'])
  assert.match(events[1],/9%/)
  data={tirion:10}
  await assert.rejects(check(async()=>{}),/paused/)
  assert.deepEqual(s.blocked,['llm'])
  await check(async key=>{data[key]=30})
  assert.equal(s.blocked.length,0)
  assert.equal(s.spent,1)
  s.deadline=1
  await assert.rejects(check(),/Deadline/)
})
