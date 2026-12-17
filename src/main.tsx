import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import './style.css'

function Setup() {
  const [status, setStatus] = useState('Checking local services…')
  useEffect(() => {
    fetch('/api/health').then(response => response.json())
      .then(data => setStatus(data.sqlite ? 'Local API and SQLite connected' : 'SQLite check failed'))
      .catch(() => setStatus('Local API unavailable'))
  }, [])
  return <main className="min-h-screen grid place-content-center bg-slate-950 text-slate-100 p-8">
    <p className="font-mono uppercase tracking-widest text-xs text-teal-300">NightCoders / Development</p>
    <h1 className="text-5xl font-semibold my-5">NightFix</h1>
    <p role="status">{status}</p>
    <p className="text-sm mt-2 text-slate-400">Run npm run doctor to check external tools.</p>
  </main>
}
createRoot(document.getElementById('root')!).render(<Setup />)
