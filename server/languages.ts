import {spawnSync} from 'node:child_process'
import {ensure} from '../scripts/omega-tirion/storage.ts'

type Language='TypeScript'|'JavaScript'|'Python'|'Java'|'Go'|'C++'
export interface LanguageAdapter {
  language:Language
  framework:string
  sources:string[]
  tests:string[]
  config:string[]
  build:string[][]
  run:string[]
  instruction:string
  parse:(output:string,exit:number|null)=>'passed'|'failed'|'unknown'
}
const specs:Record<Language,[RegExp,RegExp,RegExp]>={
  TypeScript:[/\.([cm]?ts|tsx)$/, /\.(test|spec)\./, /^(package|tsconfig)\.json$/],
  JavaScript:[/\.([cm]?js|jsx)$/, /\.(test|spec)\./, /^package\.json$/],
  Python:[/\.py$/, /(?:^|\/)test_|(?:_test\.py$)/, /^(pyproject\.toml|pytest\.ini|requirements\.txt)$/],
  Java:[/\.java$/, /\/test\/|(?:Tests?\.java$)/, /^(pom\.xml|build\.gradle(\.kts)?)$/],
  Go:[/\.go$/, /_test\.go$/, /^go\.mod$/],
  'C++':[/\.(cpp|cc|cxx)$/, /(^|\/)tests?\/|_test\./, /^CMakeLists\.txt$/]
}
function commands(language:Language,config:string[],deps:string[],tests:string[]):[string,string[][],string[]]{
  switch(language){
    case 'Python':return deps.includes('pytest')||config.includes('pytest.ini')
      ?['pytest',[['python3','-m','compileall','-f','-q','.']],['python3','-m','pytest','-q']]
      :['unittest',[['python3','-m','compileall','-f','-q','.']],['python3','-m','unittest','discover','-s',tests.every(f=>f.startsWith('tests/'))?'tests':'.']]
    case 'Go':return ['go test',[['go','build','./...']],['go','test','-count=1','./...']]
    case 'C++':return ['CTest',[['cmake','-S','.','-B','build'],['cmake','--build','build','-j','2']],['ctest','--test-dir','build','--no-tests=error']]
    case 'Java':return config.includes('pom.xml')?['JUnit Maven',[['mvn','-o','test-compile']],['mvn','-o','test']]:
      ['JUnit Gradle',[['gradle','--offline','testClasses']],['gradle','--offline','test','--info','--rerun-tasks']]
    default:{
      const build=language==='TypeScript'?[['node_modules/.bin/tsc','--noEmit']]:[['node','--version']]
      if(deps.includes('vitest'))return ['Vitest',build,['node_modules/.bin/vitest','run']]
      if(deps.includes('jest'))return ['Jest',build,['node_modules/.bin/jest','--runInBand']]
      return ['Node Test',build,['node','--test','--test-reporter=tap',...tests.map(f=>'./'+f)]]
    }
  }
}
export function adapters(files:string[],deps:string[]=[]){
  const result:LanguageAdapter[]=[]
  for(const language of Object.keys(specs) as Language[]){
    const [file,test,manifest]=specs[language]
    const inputs=files.filter(f=>file.test(f))
    if(!inputs.length)continue
    const sources=inputs.filter(f=>!test.test(f)),tests=inputs.filter(f=>test.test(f))
    const config=files.filter(f=>manifest.test(f))
    const [framework,build,run]=commands(language,config,deps,tests)
    result.push({language,framework,sources,tests,config,build,run,
      instruction:'Use '+framework+' to reproduce the '+language+' defect. Preserve existing tests and build configuration.',
      parse(output,exit){
        if(exit===null)return 'unknown'
        if(exit!==0)return /ERR_ASSERTION|AssertionError|AssertionFailedError|--- FAIL:|\*\*\*Failed|Failures: [1-9]/.test(output)?'failed':'unknown'
        const passed=output.split('\n').some(line=>
          /^(?:# pass [1-9]|Ran [1-9]|ok[ \t]+\S)/.test(line) ||
          /(?:^|\s)(?:Tests run: [1-9]|out of [1-9]|[1-9]\d{0,8} (?:passed|tests completed))/.test(line))
        return passed?'passed':'unknown'
      }})
  }
  return result
}

// Only for a disposable, explicitly trusted checkout. Never invoked by issue discovery.
export function verifyProject(adapter:LanguageAdapter,root:string,signal:AbortSignal){
  ensure(adapter.tests.length>0 && adapter.sources.length>0)
  const commands=[...adapter.build,adapter.run]
  for(const [i,[cmd,...args]] of commands.entries()){
    signal.throwIfAborted()
    const proc=spawnSync(cmd,args,{cwd:root,env:{PATH:process.env.PATH,HOME:root,NO_COLOR:'1'},
      timeout:60000,killSignal:'SIGKILL',maxBuffer:1024*1024,encoding:'utf8'})
    if(proc.error)return (proc.error as NodeJS.ErrnoException).code==='ENOENT'?'missing tool':'execution stopped'
    if(i===commands.length-1)return adapter.parse(proc.stdout+'\n'+proc.stderr,proc.status)
    if(proc.status!==0)return 'build failed'
  }
  return 'unknown'
}
