import { existsSync, readdirSync } from 'node:fs'
import { exportRun, inspect } from './public.ts'
import { ensure, reportFailure, runs, uuid } from './storage.ts'

try {
  const [action, id, ...extra] = process.argv.slice(2)
  ensure(!extra.length && (action === 'list' ? !id : !!id && uuid.test(id)), 'Invalid run arguments')
  if (action === 'list') {
    const names = existsSync(runs) ? readdirSync(runs) : []
    for (const name of names.filter(name => uuid.test(name)).sort()) {
      try {
        const { version, startedAt, mode, status, completed } = inspect(runs, name)
        console.log(name, `v${version}`, startedAt, mode, status, completed.at(-1) ?? '-')
      } catch { console.log(name, 'unavailable or invalid') }
    }
  } else if (action === 'inspect') {
    console.log(JSON.stringify(inspect(runs, id), null, 2))
  } else {
    ensure(action === 'export')
    exportRun(runs, id)
    console.log(`runs/public/${id}.json`)
  }
} catch (error) { reportFailure(error) }
