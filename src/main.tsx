import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { Icon, Wave } from './dashboard/art.tsx'
import { Evidence, Gates, github } from './dashboard/Evidence.tsx'
import { Timeline } from './dashboard/Timeline.tsx'
import { dates, duration, readReport, type Zone } from './dashboard/report.ts'
import snapshot from './dashboard/e4fb1274-31be-4154-a029-7190a635b96e.json?raw'
import { Issues } from './dashboard/Issues.tsx'
import { Brief, Recovery } from './dashboard/Brief.tsx'
import repairs from './dashboard/issues.json?raw'
import recovery from './dashboard/recovery.json?raw'
import './style.css'
import './emerald.css'

import {lazy,Suspense} from 'react'
const Workspace=import.meta.env.DEV?lazy(async()=>({default:(await import('./dashboard/Workspace.tsx')).Workspace})):null
const report = readReport(snapshot)
const pages = [
  ['overview','Overview','overview'], ['repairs','Repairs','code'], ['watch','Night runs','play'],
  ['recovery','Recovery','pulse'], ['quality','Quality gates','shield']
] as const
const current = () => Workspace&&location.hash==='#local'?'local' as const : pages.find(([id])=>location.hash==='#'+id)?.[0] ?? 'overview'
const downloads = {
  overview: JSON.stringify({watch:JSON.parse(snapshot),separatePreviews:JSON.parse(repairs)},null,2),
  repairs, recovery, watch:snapshot, quality:snapshot
}

function Dashboard() {
  const [zone, setZone] = useState<Zone>('IST')
  const [page, setPage] = useState(current)
  useEffect(()=>{
    function change(){setPage(current()); window.scrollTo(0,0)}
    window.addEventListener('hashchange',change)
    return ()=>window.removeEventListener('hashchange',change)
  },[])
  const overview = page==='overview'
  return <div className="shell">
    <div className="sidebar">
      <a href="#overview" className="logo"><svg width="34" height="36" viewBox="0 0 34 36" aria-hidden="true"><path fill="currentColor" d="M25 1C-8 9-3 49 33 28C11 35 7 15 25 1"/></svg>NightFix</a>
      <nav aria-label="Dashboard">{pages.map(([id,title,icon])=><a href={'#'+id} key={id} aria-current={page===id?'page':undefined}><Icon name={icon} size={21}/>{title}</a>)}{Workspace&&<a href="#local" aria-current={page==='local'?'page':undefined}><Icon name="branch" size={21}/>Local</a>}</nav>
      <a className="owner" href="https://github.com/Lokendra-Singh-Rajput"><span>LR</span>Lokendra</a>
    </div>
    <main className={overview?'morning':''}>
      {overview && <Wave/>}
      {page==='local'? Workspace&&<Suspense fallback={<p>Opening workspace…</p>}><Workspace/></Suspense>:<>
      <div className="topline">
        <a href={github}><Icon name="branch" size={21}/>NightFix · Recorded</a>
        {overview ? <a href={github+'/blob/main/docs/WORKSPACE.md'}>Run locally ↗</a> : <div className="zones" role="group" aria-label="Time zone">
          {(['IST','UTC'] as const).map(z=><button key={z} aria-pressed={zone===z} onClick={()=>setZone(z)}>{z}</button>)}
        </div>}
        <a href={'data:application/json;charset=utf-8,'+encodeURIComponent(downloads[page])} download={'nightfix-'+page+'.json'} aria-label="Download sanitized JSON" title="Download sanitized JSON"><Icon name="share" size={23}/></a>
      </div>
      {page==='repairs' ? <Issues zone={zone}/> : page==='recovery' ? <Recovery zone={zone}/> :
        !report ? <h1>Overnight report unavailable</h1> : page==='quality' ? <>
          <div className="hero"><h1>Quality gates</h1><p>Overnight watch · {dates(report.start,report.end,zone)}</p></div>
          <Gates report={report} zone={zone}/>
        </> : <>
          {overview ? <div className="headline"><a href="#watch">Overnight report</a><h1>Morning brief</h1></div> :
            <div className="hero"><h1>Night runs</h1><div className="meta line"><span>{dates(report.start,report.end,zone)}</span>
              <a href={github+'/tree/'+report.base}><Icon name="commit"/>{report.base.slice(0,8)}</a></div></div>}
          <dl className="stats">
            <div><dt>Monitored</dt><dd>{duration(report.monitored)}</dd></div>
            <div><dt>Local repairs</dt><dd>{report.verified}/{report.repairs.length}</dd></div>
            <div><dt>Observations</dt><dd>{report.polls.length}</dd></div>
            <div><dt>Gaps</dt><dd>{report.gaps}</dd></div>
          </dl>
          {overview ? <Brief/> : <>
            <Timeline report={report} zone={zone}/><Evidence report={report} zone={zone}/>
            <footer>Sanitized watch log <code>{report.runId}</code></footer>
          </>}
        </>}
      </>}
    </main>
  </div>
}
createRoot(document.getElementById('root')!).render(<Dashboard />)
