import { readdirSync, readFileSync, lstatSync } from 'node:fs'
import assert from 'node:assert/strict'
const index = readFileSync('dist/index.html','utf8')
assert(index.includes('/NightFix/assets/'))
for (const name of readdirSync('dist',{recursive:true})) {
  const stat = lstatSync('dist/'+name)
  if (name==='assets' && stat.isDirectory()) continue
  assert(stat.isFile() && (name==='index.html' || /^assets\/[\w-]+\.(js|css)$/.test(name)), 'Unexpected deployment file')
  const data = readFileSync('dist/'+name,'utf8')
  assert(!/\/Users\/|\/home\/|PRIVATE KEY-----|github_pat_|gh[pousr]_[\w]{30}|sk-[\w-]{32}|SONAR_TOKEN=|\.data\/|\/api\/workspace/.test(data),'Private content in build')
}
