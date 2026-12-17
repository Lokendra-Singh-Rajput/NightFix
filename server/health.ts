import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export function health(directory: string) {
  mkdirSync(directory, { recursive: true })
  const db = new DatabaseSync(join(directory, 'nightfix.sqlite'))
  try {
    db.exec('CREATE TABLE IF NOT EXISTS environment (id INTEGER PRIMARY KEY)')
    return { service: 'nightfix', sqlite: db.prepare('PRAGMA quick_check').get()?.quick_check === 'ok' }
  } finally {
    db.close()
  }
}
