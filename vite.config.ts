import {middleware} from './server/workspace.ts'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { health } from './server/health.ts'

export default defineConfig({
  base: process.env.NIGHTFIX_PAGES ? "/NightFix/" : "/", publicDir: false, envDir: false,
  server: { host: '127.0.0.1', strictPort: true, fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.data/**', '**/.cache/**', '**/runs/**'] } },
  plugins: [tailwindcss(), {
    name: 'nightfix-local-health',
    configureServer(server) {
      server.middlewares.use('/api/workspace', middleware())
      server.middlewares.use('/api/health', (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(health('.data')))
      })
    }
  }]
})
