import { useRef, useState } from 'react'
import { clock, duration, timestamp, type Report, type Zone } from './report.ts'
import { Icon } from './art.tsx'

export const repository = 'Lokendra-Singh-Rajput/NightFix'
export const github = `https://github.com/${repository}`
type Props = { report: Report; zone: Zone }

function Patch({ hash }: { hash: string }) {
  const [message, setMessage] = useState('')
  const code = useRef<HTMLElement>(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(hash)
      setMessage('Copied')
    } catch {
      window.getSelection()?.selectAllChildren(code.current!)
      setMessage('Copy unavailable. Select the hash and copy it manually.')
    }
  }
  return <div className="patch">
    <span>Patch SHA-256</span><code ref={code}>{hash}</code>
    <button className="action" onClick={copy}><Icon name={message === 'Copied' ? 'check' : 'copy'}/> Copy hash</button>
    <span role="status">{message}</span>
  </div>
}

function Repairs({ report: { repairs }, zone }: Props) {
  return <>
    <div className="line intro">
      <p><strong>Local only.</strong> Isolated diagnostic examples, not published or merged.</p>
      <details className="workflow">
        <summary><Icon name="info" size={16}/> How repairs work <Icon name="down" size={14}/></summary>
        <div>
          <h3>Omega orchestration</h3>
          <p>Omega schedules polls and coordinates five stages. Scout selects a local example. Detective uses Tirion to diagnose it. With Tirion, Reproducer writes a regression test and Surgeon writes the patch. Guardian checks the result independently.</p>
          <p>The log records the overall interval, outcome, receipt count and patch digest, not per-stage times or source code. Rule names are examples, not live service errors.</p>
        </div>
      </details>
    </div>
    {!repairs.length ? <p>No local repairs recorded.</p> : <div className="records">
      <div className="repair grid columns" aria-hidden="true">
        <span>Rule</span><span>Started · {zone}</span><span>Duration</span><span>Receipts</span><span>Outcome</span>
      </div>
      {repairs.map(r => <details key={r.rule}>
        <summary className="repair grid">
          <code className="rule"><Icon name="code"/>{r.rule}</code>
          <span><span className="sr">Started </span>{clock(r.start, zone)}</span>
          <span><span className="sr">Duration </span>{duration(r.end - r.start)}</span>
          <span>{r.receipts} <span className="mobile-label">receipts</span></span>
          {r.status === 'local_verified' ? <span className="ok"><Icon name="verified" size={16}/>Verified</span> : <span>{r.status}</span>}
          <Icon name="down" size={16}/>
        </summary>
        <div className="expanded">
          <p>{timestamp(r.start, zone)} – {clock(r.end, zone)} {zone} · {r.receipts} verified stage receipts</p>
          {r.hash ? <Patch hash={r.hash}/> : <p>No patch hash recorded.</p>}
        </div>
      </details>)}
    </div>}
  </>
}

export function Gates({ report: { gates, triage }, zone }: Props) {
  return <>
    <p className="intro">Latest SonarQube check for each observed PR head. These results do not cover local patches or later merges.</p>
    {!gates.length ? <p>No gate checks recorded.</p> : <div className="records">
      <div className="gate grid columns" aria-hidden="true"><span>Pull request</span><span>Gate</span><span>Findings</span><span>Checked · {zone}</span><span>Commit</span></div>
      {gates.map(g => <div className="gate grid" key={g.pr}>
        <a href={`${github}/pull/${g.pr}`}>PR #{g.pr}<Icon name="external" size={14}/></a>
        <span className={g.quality === 'OK' ? 'ok' : ''}>{g.quality === 'OK' && <Icon name="verified" size={16}/>}{g.quality}</span>
        <span>{g.count ?? 'Unknown'} <span className="mobile-label">findings</span></span>
        <span><span className="mobile-label">Checked </span>{timestamp(g.checked, zone)}</span>
        <a href={`${github}/commit/${g.sha}`} title={g.sha}><Icon name="commit"/><code>{g.sha.slice(0, 8)}</code><Icon name="external" size={14}/></a>
      </div>)}
    </div>}
    {!!triage.length && <aside><h3>GitHub triage</h3>{triage.map((item, i) => <p key={i}>
      {timestamp(item.at, zone)} {zone} · <a href={`${github}/issues/${item.issue}`}>Issue #{item.issue}</a>
      {item.draft && <> · <a href={`${github}/pull/${item.draft}`}>Draft #{item.draft}</a></>}
    </p>)}</aside>}
  </>
}

function Events({ report: { events, totals }, zone }: Props) {
  const [type, selectType] = useState('')
  const [query, search] = useState('')
  const visible = events.filter(e => (!type || e.type === type) &&
    `${timestamp(e.at, zone)} ${e.type} ${e.detail}`.toLowerCase().includes(query.trim().toLowerCase()))
  return <>
    <p className="intro">Observations: {totals.active} active · {totals.unchanged} unchanged · {totals.idle} idle · {totals.unavailable} unavailable</p>
    <div className="filters">
      <select aria-label="Event type" value={type} onChange={e => selectType(e.target.value)}>
        <option value="">All events</option>{[...new Set(events.map(e => e.type))].map(t => <option key={t}>{t}</option>)}
      </select>
      <input type="search" placeholder="Search events…" aria-label="Search events" value={query} onChange={e => search(e.target.value)}/>
      <span role="status">{visible.length} of {events.length}</span>
    </div>
    {!visible.length ? <p>No matching events. Try another rule, time or PR number.</p> : <ol className="records">
      {visible.map(e => <li className="event grid" key={`${e.at}-${e.type}`}>
        <span>{timestamp(e.at, zone)} {zone}</span><code>{e.type}</code><span>{e.detail}</span>
      </li>)}
    </ol>}
  </>
}

export function Evidence(props: Props) {
  const [view, setView] = useState(0)
  const { repairs, gates, events } = props.report
  const views = [
    ['Local repairs', repairs.length, Repairs],
    ['SonarQube gates', gates.length, Gates],
    ['Event history', events.length, Events],
  ] as const
  const Current = views[view][2]
  return <section aria-label="Watch evidence">
    <div className="views" role="group" aria-label="Evidence views">
      {views.map(([name, count], i) => <button key={name} aria-pressed={view === i} onClick={() => setView(i)}>
        {name} <span>{count}</span>
      </button>)}
    </div>
    <Current {...props}/>
  </section>
}
