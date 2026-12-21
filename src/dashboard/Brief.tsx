import { useState } from 'react'
import { Icon } from './art.tsx'
import { github } from './Evidence.tsx'
import { cases, seconds, stages } from './Issues.tsx'
import records from './issues.json'
import recovery from './recovery.json'
import { timestamp, type Zone } from './report.ts'

export function Brief() {
  const item = records.find(r=>r.issue===20)
  const [active, select] = useState<number | null>(null)
  if (!item?.exact) return <p>Matching repair evidence unavailable.</p>
  const info = cases.get(item.issue)!
  const details = [info.problem,info.diagnosis,info.red,info.fix,info.green]
  const ok = item.quality==='OK'
  const pr = github+'/pull/'+item.pr
  return <div className="brief">
    <section className="review">
      <div className="review-head"><h2>Repair review</h2><code>Separate run · {seconds(item.times[8]-item.times[0])}</code></div>
      <a className="issue-link" href="#repairs">#{item.issue} {info.title}</a>
      <div className="pipeline" role="group" aria-label="Inspect agent work">
        {stages.map((name,i)=><button key={name} aria-pressed={active===i} onClick={()=>select(active===i?null:i)}>
          <span><Icon name="check" size={21}/></span>{name}
        </button>)}
      </div>
      {active!==null && <p className="agent-note" aria-live="polite"><strong>{stages[active]}</strong>
        {active>0 && active<4 && <> · Tirion · {item.steps[active-1]} model steps</>} — {details[active]}</p>}
      <div className="diff">
        <a href={pr+'/files'}>{item.file}<Icon name="external" size={15}/></a>
        <code><del>row.base === expected.base</del>
          <ins>const destination = 'target' in row ? row.target : row.base</ins>
          <ins>destination === expected.base</ins></code>
      </div>
    </section>
    <section className="proof">
      <div className="line"><h2>Verification</h2>{ok && <Icon name="verified" size={50}/>}</div>
      <dl>
        <div><dt>Regression</dt><dd>Fail → Pass</dd></div>
        <div><dt>SonarQube</dt><dd><a href={'https://sonarcloud.io/dashboard?id=Lokendra-Singh-Rajput_NightFix&pullRequest='+item.pr}>{ok?'Passed':item.quality}</a></dd></div>
        <div><dt>PR #{item.pr}</dt><dd>Exact match</dd></div>
      </dl>
      <a className="patch" href={pr+'/files'}>Review patch <Icon name="external" size={24}/></a>
    </section>
  </div>
}

export function Recovery({zone}:{zone:Zone}) {
  const {results, timeline, recoveryCount, durationMs} = recovery
  const same = results.red.testHash===results.green.testHash
  const events = timeline.filter(e=>['stage.completed','process.killed','run.resumed'].includes(e.type))
  return <>
    <div className="hero"><h1>Recovery</h1><p>Recorded fixture run · {seconds(durationMs)} · {recoveryCount} restart</p></div>
    <section className="resume">
      <h2>Checkpoint history</h2>
      <p>After the regression failed, the demo stopped the process. Omega resumed at the fix with the saved test.</p>
      <ol>{events.map(e=><li key={e.sequence}>
        <time dateTime={e.timestamp}>{timestamp(Date.parse(e.timestamp),zone)} {zone}</time>
        <code>{e.type}</code><span>{e.stage}</span>
      </li>)}</ol>
      <p>{same?'Same regression test':'Test changed'} · {results.red.failed} failed before · {results.green.passed} passed after</p>
      <code>{results.red.testHash}</code>
    </section>
  </>
}
