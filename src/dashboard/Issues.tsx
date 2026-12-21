import { useState } from 'react'
import { Icon, NightSky } from './art.tsx'
import { github } from './Evidence.tsx'
import { clock, timestamp, type Zone } from './report.ts'
import records from './issues.json'

const stages = ['Scout', 'Detective', 'Reproducer', 'Surgeon', 'Guardian']
const colors = ['#83d6ff','#a8adff','#e4b1fa','#f7cb93','#74e6c0']
const cases = new Map([
  [20, {title:'Stacked PR validation', problem:'Guardian rejected a passing check when a PR targeted another feature branch.',
    diagnosis:'Guardian compared the GitHub destination with the SonarQube analysis base.',
    red:'A matching target returned branch_mismatch.',
    fix:'Check the explicit target first. Use the base only when the target is absent.',
    green:'The same test now accepts the matching target. Conflicting targets stay blocked.'}],
  [17, {title:'Missing GitHub issues', problem:'Scout stopped after a short page and silently missed issues on the next page.',
    diagnosis:'The pagination check only recognized a quoted next relation.',
    red:'The test expected two issues. Scout returned only the first.',
    fix:'Parse the next relation in the Link header and continue on the fixed GitHub endpoint.',
    green:'The same test now returns both issues, in order, in two requests.'}]
])
const seconds = (ms:number) => (ms/1000).toFixed(ms < 100 ? 3 : 1)+'s'

export function Issues({zone}:{zone:Zone}) {
  const [selected, select] = useState(0)
  const [stage, focus] = useState(4)
  const r = records[selected]
  const c = cases.get(r.issue)!
  const t = r.times
  const intervals = [[0,1],[1,2],[3,4],[6,7],[7,8]]
  const messages = ['Plan recorded for issue #'+r.issue+'.', c.diagnosis, c.red, c.fix, c.green]
  const [from,to] = intervals[stage]
  const pr = github+'/pull/'+r.pr
  const sonar = 'https://sonarcloud.io/dashboard?id=Lokendra-Singh-Rajput_NightFix&pullRequest='+r.pr
  return <>
    <div className="hero">
      <NightSky/>
      <h1>Issue repairs</h1>
      <div className="meta line"><span><Icon name="calendar"/>21 Dec 2026</span><span>Omega + Tirion</span></div>
    </div>
    <div className="case-picker" role="group" aria-label="Select issue">
      {records.map((entry,i)=><button key={entry.issue} aria-pressed={i===selected}
        onClick={()=>{select(i);focus(4)}}>
        <span className="case-number">#{entry.issue}</span>
        <span>{cases.get(entry.issue)?.title}</span>
        <span className="runtime"><Icon name="clock" size={14}/>{seconds(entry.times[8]-entry.times[0])}</span>
      </button>)}
    </div>
    <div className="review-layout">
      <section className="trace">
        <div className="line"><h2>Agent activity</h2><span className="finished"><Icon name="check" size={14}/>Review ready</span></div>
        <p className="reason">{c.problem}</p>
        <div className="trace-axis"><span>{clock(t[0],zone)} {zone}</span><span>{seconds(t[8]-t[0])} elapsed</span></div>
        <div className="trace-list" role="group" aria-label="Agent details">
          {intervals.map(([a,b],i)=><button key={a} aria-pressed={i===stage} onClick={()=>focus(i)}>
            <span><Icon name="verified" size={15}/>{stages[i]}</span>
            <span className="rail"><i style={{left:(t[a]-t[0])*100/(t[8]-t[0])+'%',width:(t[b]-t[a])*100/(t[8]-t[0])+'%',background:colors[i]}}/></span>
            <code>{seconds(t[b]-t[a])}</code>
          </button>)}
        </div>
        <div className="trace-detail" aria-live="polite">
          <div><strong style={{color:colors[stage]}}>{stages[stage]}</strong> · {clock(t[from],zone)} – {clock(t[to],zone)} {zone}
            {stage>0 && stage<4 && <> · Tirion · {r.steps[stage-1]} model steps</>}</div>
          <p>{messages[stage]}</p>
        </div>
      </section>
      <section className="verdict">
        <div className="line"><h2>Repair review</h2><a href={github+'/issues/'+r.issue}>Issue #{r.issue}<Icon name="external" size={14}/></a></div>
        <code className="filename">{r.file}</code>
        <p>{c.fix}</p>
        <div className="test-flow"><span>Failed before</span><Icon name="right"/><span>Passed after</span></div>
        <div className="small">Same regression test · SHA-256 {r.testHash.slice(0,10)}</div>
        <div className="gate-summary">
          <div className="line"><strong>SonarQube · PR #{r.pr}</strong><a className={r.quality==='OK'?'ok':''} href={sonar}>
            {r.quality==='OK'?'Passed':r.quality}<Icon name="external" size={14}/></a></div>
          <p className="small">{r.findings} findings · {timestamp(r.analyzed,zone)} {zone}</p>
          <p>{r.exact?'The published fix and test match this preview.':'This check covers an earlier fix. The preview shown here differs from the PR.'}</p>
        </div>
        <a className="action open-diff" href={pr+'/files'}>Review PR #{r.pr} changes <Icon name="external" size={15}/></a>
      </section>
    </div>
    <details key={r.issue} className="provenance">
      <summary><Icon name="commit"/>Revisions and evidence hashes <Icon name="down"/></summary>
      <p>Preview base <code>{r.base}</code></p>
      <p>PR head <a href={github+'/commit/'+r.head}><code>{r.head}</code></a></p>
      <p>Patch SHA-256 <code>{r.patchHash}</code></p>
      <p>Test SHA-256 <code>{r.testHash}</code></p>
    </details>
    <footer>Recorded issue previews · Separate from the overnight watch · Bars show time between recorded events. Planning precedes the first event.</footer>
  </>
}
