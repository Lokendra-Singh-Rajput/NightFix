import { spawnSync } from 'node:child_process'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import ts from 'typescript'
import { ensure } from '../../omega-tirion/storage.ts'
import { git, type Plan } from './plan.ts'

function inspect(text: string, preserveCli = false) {
  const tree = ts.createSourceFile('module.ts', text, ts.ScriptTarget.Latest, true)
  const imports: string[] = []
  // Only a final, top-level CLI guard is inactive when the module is imported.
  const last = tree.statements.at(-1)
  const cli = preserveCli && last && ts.isIfStatement(last) && !last.elseStatement &&
    ts.isBlock(last.thenStatement) && last.expression.getText(tree) === 'import.meta.main'
    ? last : undefined
  if (preserveCli) imports.push(cli?.getText(tree) ?? '')
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) {
        ensure(ts.isStringLiteral(node.moduleSpecifier))
        imports.push(node.moduleSpecifier.text)
      }
    }
    if (cli && node === cli.thenStatement) return
    ensure(node.kind !== ts.SyntaxKind.ImportKeyword && !ts.isImportEqualsDeclaration(node) &&
      !(ts.isIdentifier(node) && ['require','process','eval','Function','globalThis'].includes(node.text)),
      'Unsupported runtime capability')
    ts.forEachChild(node, visit)
  }
  visit(tree)
  ensure(!text.includes('@ts-') && !text.includes('/// <reference') && !text.includes('\0'))
  return imports
}

export function validateTest(text: string, target: string) {
  const modules = inspect(text)
  const expected = ['node:test','node:assert/strict','../'+target]
  ensure(modules.length === expected.length && expected.every(m => modules.includes(m)), 'Unexpected test imports')
}

export function edit(source: string, changes: unknown) {
  ensure(Array.isArray(changes) && changes.length && changes.length <= 5, 'Expected up to five replacements')
  let size = 0
  const edits = changes.map(change => {
    const { before, after } = change ?? {}
    ensure(typeof before === 'string' && before && typeof after === 'string' && after !== before)
    size += before.length + after.length
    const start = source.indexOf(before)
    ensure(size <= 12000 && start >= 0 && start === source.lastIndexOf(before), 'Ambiguous or oversized edit')
    return { start, end: start + before.length, after }
  }).sort((a,b) => b.start - a.start)
  let limit = source.length, result = source
  for (const { start, end, after } of edits) {
    ensure(end <= limit, 'Overlapping edits')
    result = result.slice(0,start) + after + result.slice(end)
    limit = start
  }
  ensure(result.trim() && result !== source && JSON.stringify(inspect(result,true)) === JSON.stringify(inspect(source,true)),
    'Unexpected module changes')
  return result
}

export function checkout(root: string, repo: string, p: Plan) {
  git(root,'init','-q')
  writeFileSync(join(root,'package.json'),'{"type":"module"}')
  symlinkSync(resolve(repo,'node_modules'),join(root,'node_modules'))
  for (const [path,text] of p.files) {
    mkdirSync(dirname(join(root,path)),{recursive:true})
    writeFileSync(join(root,path),text,{flag:'wx'})
  }
  git(root,'add','--', ...p.files.keys())
  mkdirSync(join(root,'tests'))
}

// Generated code is only an untrusted review candidate. Never run repository scripts here.
export function regression(root: string, repo: string, test: string, red: boolean) {
  const result = spawnSync(process.execPath,['--permission','--allow-fs-read=.',
    '--allow-fs-read='+resolve(repo,'node_modules'),'--max-old-space-size=192',
    '--test','--test-isolation=none','--test-reporter=tap',test],
    {cwd:root, encoding:'utf8',timeout:15000,killSignal:'SIGKILL',maxBuffer:128000,
      env:{HOME:root,TZ:'UTC',NODE_NO_WARNINGS:'1'}})
  const text = result.stdout ?? ''
  ensure(!result.error && !result.signal && result.status === (red ? 1 : 0) &&
    ['tests 1','suites 0','skipped 0','cancelled 0','todo 0',red?'fail 1':'fail 0',red?'pass 0':'pass 1']
      .every(line => text.split('\n').filter(x => x === '# '+line).length === 1) &&
    (!red || /^  code: 'ERR_ASSERTION'$/m.test(text)),
    red ? 'Expected exactly one failing assertion' : 'Regression did not pass cleanly')
}

export function typecheck(root: string, test: string) {
  const result = spawnSync(process.execPath,[join(root,'node_modules/typescript/bin/tsc'),
    '--noEmit','--strict','--skipLibCheck','--allowImportingTsExtensions','--module','ESNext',
    '--moduleResolution','Bundler','--target','ES2023','--types','node',test],
    {cwd:root,timeout:30000,maxBuffer:128000,env:{HOME:root}})
  ensure(result.status === 0 && !result.error, 'TypeScript rejected the regression or its dependencies')
}
