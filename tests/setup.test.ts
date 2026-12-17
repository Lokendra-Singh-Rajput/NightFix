import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { health } from '../server/health.ts'

test('SQLite initializes and reopens', t => {
  const dir = mkdtempSync(join(tmpdir(), 'nightfix-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  for (let i=0; i<2; i++) assert.deepEqual(health(dir), { service:'nightfix', sqlite:true })
})
