import test from 'node:test'
import assert from 'node:assert/strict'
import {adapters,verifyProject} from '../server/languages.ts'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const samples=[
 ['TypeScript','a.ts','a.test.ts','tsconfig.json','Node Test','# pass 1'],
 ['JavaScript','a.js','a.spec.js','package.json','Jest','Tests: 1 passed'],
 ['Python','a.py','test_a.py','pytest.ini','pytest','1 passed'],
 ['Java','A.java','ATest.java','pom.xml','JUnit Maven','Tests run: 2'],
 ['Java','A.java','ATest.java','build.gradle','JUnit Gradle','2 tests completed'],
 ['Go','a.go','a_test.go','go.mod','go test','ok  package'],
 ['C++','a.cc','tests/a.cc','CMakeLists.txt','CTest','0 tests failed out of 2'],
 ['TypeScript','a.ts','a.test.ts','tsconfig.json','Vitest','Tests 1 passed']
]
for(const [language,file,spec,config,runner,output] of samples)test(language+' '+runner+' plan and result',()=>{
  const [a]=adapters([file,spec,config],[runner.toLowerCase()])
  assert.equal(a.language,language)
  assert.equal(a.framework,runner)
  assert.deepEqual(a.tests,[spec])
  assert.deepEqual(a.config,[config])
  assert.equal(a.parse(output,0),'passed')
  assert.equal(a.parse('no tests',0),'unknown')
  assert.equal(a.parse('missing tool',1),'unknown')
  assert.equal(a.parse('AssertionError',1),'failed')
})
for(const python of [true,false])test('offline process red and green '+(python?'unittest':'Node'),()=>{
  const root=mkdtempSync(join(tmpdir(),'nf-lang-'))
  const source=python?'a.py':'a.mjs', spec=python?'test_a.py':'a.test.mjs'
  const [adapter]=adapters([source,spec])
  try{
    const signal=new AbortController().signal
    writeFileSync(join(root,spec),python?'import unittest,a\nclass Example(unittest.TestCase):\n def test_value(self): self.assertEqual(a.value,2)\n':"import test from 'node:test';import assert from 'node:assert/strict';import {value} from './a.mjs';test('value',()=>assert.equal(value,2))")
    for(const n of [1,2]){
      writeFileSync(join(root,source),(python?'value=':'export const value=')+n+'\n')
      assert.equal(verifyProject(adapter,root,signal),n===1?'failed':'passed')
    }
  }finally{rmSync(root,{recursive:true,force:true})}
})
