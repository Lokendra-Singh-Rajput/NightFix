import { randomUUID, createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const runs = fileURLToPath(new URL('../../runs/', import.meta.url))
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export class DemoFailure extends Error {}

export function ensure(condition: unknown, message = 'Invalid or inconsistent run data'): asserts condition {
  if (!condition) throw new DemoFailure(message)
}

export function hash(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

export function directory(path: string, create = false) {
  if (create && !existsSync(path)) mkdirSync(path, { mode: 0o700 })
  ensure(lstatSync(path).isDirectory(), 'Expected a directory, not a link')
  return path
}

export function runPath(base: string, id: string) {
  ensure(uuid.test(id), 'Expected a NightFix run UUID')
  return directory(join(directory(base), id))
}

export function allocate(base = runs) {
  const path = join(directory(base, true), randomUUID())
  mkdirSync(path, { mode: 0o700 })
  return path
}

export function read(path: string, limit = 4 * 1024 * 1024) {
  const stat = lstatSync(path)
  ensure(stat.isFile() && stat.nlink === 1 && stat.size <= limit, 'Invalid artifact, link or size')
  return readFileSync(path, 'utf8')
}

// A killed writer leaves either complete generation; no shared temporary name or partial destination.
export function atomic(path: string, text: string) {
  const tmp = `${path}.${randomUUID()}.tmp`
  writeFileSync(tmp, text, { flag: 'wx', mode: 0o600, flush: true })
  renameSync(tmp, path)
  const dir = openSync(dirname(path), 'r')
  try { fsyncSync(dir) } finally { closeSync(dir) }
}

export function saveArtifact(path: string, text: string) {
  if (existsSync(path)) ensure(read(path) === text, 'Conflicting saved artifact')
  else atomic(path, text)
}

export function reportFailure(error: unknown) {
  process.exitCode = 1
  console.error(error instanceof DemoFailure ? error.message : 'Run unavailable or invalid; check storage and the Omega run lock')
}
