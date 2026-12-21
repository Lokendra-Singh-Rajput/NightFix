import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { Brand, Icon, NightSky } from './dashboard/art.tsx'
import { Evidence, github, repository } from './dashboard/Evidence.tsx'
import { Timeline } from './dashboard/Timeline.tsx'
import { dates, duration, readReport, type Zone } from './dashboard/report.ts'
import snapshot from './dashboard/e4fb1274-31be-4154-a029-7190a635b96e.json?raw'
import { Issues } from './dashboard/Issues.tsx'
import repairs from './dashboard/issues.json?raw'
import './style.css'

const report = readReport(snapshot)


function Dashboard() {
  const [zone, setZone] = useState<Zone>('IST')
  const [issues, setIssues] = useState(location.hash !== '#watch')
  const download = `data:application/json;charset=utf-8,${encodeURIComponent(issues ? repairs : snapshot)}`
  function select(next: boolean) {
    history.replaceState(null, '', next ? '#repairs' : '#watch')
    setIssues(next)
  }
  return <>
    <header>
      <div className="wrap line">
        <Brand/>
        <nav aria-label="Dashboard">
          <button aria-pressed={issues} onClick={() => select(true)}><Icon name="branch"/>Issue repairs</button>
          <button aria-pressed={!issues} onClick={() => select(false)}><Icon name="history"/>Overnight report</button>
        </nav>
        <a className="repository" href={github}><Icon name="repo"/>{repository}</a>
        {report && <>
          <div className="zones" role="group" aria-label="Time zone">
            {(['IST', 'UTC'] as const).map(z => <button key={z} aria-pressed={zone === z}
              title={z === 'IST' ? 'India Standard Time (UTC+05:30)' : 'Coordinated Universal Time'}
              onClick={() => setZone(z)}>{z}</button>)}
          </div>
          <a className="action download" href={download} download={issues ? 'nightfix-repairs.json' : `${report.runId}.json`} aria-label="Download sanitized JSON">
            <Icon name="download" size={16}/><span>Download JSON</span>
          </a>
        </>}
      </div>
    </header>
    <main className="wrap">
      {issues ? <Issues zone={zone}/> : !report ? <><h1>Overnight report unavailable</h1><p>The public snapshot is missing, invalid or incomplete. No results can be confirmed.</p></> : <>
        <div className="hero">
          <NightSky/>
          <div className="line"><h1>Overnight report</h1><span className="finished"><Icon name="check" size={15}/>Finished</span></div>
          <div className="meta line">
            <span><Icon name="calendar" size={16}/>{dates(report.start, report.end, zone)}</span>
            <a href={`${github}/tree/${report.base}`} title={report.base} aria-label={`GitHub revision ${report.base}`}>
              <Icon name="commit"/><code>{report.base.slice(0, 8)}</code><Icon name="external" size={14}/>
            </a>
          </div>
        </div>
        <dl className="metrics">
          <div><dt><Icon name="clock"/>Monitored</dt><dd>{duration(report.monitored)}</dd></div>
          <div><dt><Icon name="verified"/>Local repairs verified</dt><dd className="verified">{report.repairs.length ? `${report.verified}/${report.repairs.length}` : '—'}</dd></div>
          <div><dt><Icon name="eye"/>Observations</dt><dd>{report.polls.length}</dd></div>
          <div><dt><Icon name="pulse"/>Recorded gaps</dt><dd>{report.gaps}</dd></div>
        </dl>
        <Timeline report={report} zone={zone}/>
        <Evidence report={report} zone={zone}/>
        <footer>Sanitized watch log <code>{report.runId}</code></footer>
      </>}
    </main>
  </>
}
createRoot(document.getElementById('root')!).render(<Dashboard />)
