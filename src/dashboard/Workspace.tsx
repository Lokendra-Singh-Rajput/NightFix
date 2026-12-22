import {useEffect,useState} from 'react'
import type {workspace} from '../../server/workspace.ts'
type Model=ReturnType<ReturnType<typeof workspace>['state']>
export function Workspace(){
  const [repository,setRepository]=useState('')
  const [consent,setConsent]=useState(false)
  const [model,setModel]=useState<Model>()
  const [error,setError]=useState('')
  const [number,select]=useState(0)
  const [minutes,duration]=useState(10)
  const [sending,setSending]=useState(false)
  async function request(action?:string,id=number){
    if(action){setSending(true);setError('');setConsent(false)}
    try{
      const response=await fetch('/api/workspace',{method:action?'POST':'GET',headers:{'X-NightFix':'local','Content-Type':'application/json'},
        body:action?JSON.stringify({action,number:id,minutes,calls:3,consent,repository:action==='connect'?repository.trim():undefined}):undefined})
      const result=await response.json()
      if(!response.ok) setError(result.error)
      else if(result.name) setModel(result)
    }catch{setError('Local service unavailable. Check the development server.')}
    finally{if(action)setSending(false)}
  }
  useEffect(()=>{
    void request()
    const timer=setInterval(()=>void request(),2500)
    return ()=>clearInterval(timer)
  },[])
  const current=model?.issues.find(x=>x.number===number)
  const ready=consent&&model?.tools.enabled&&model.tools.tirion&&model.tools.omega&&!model.busy&&!sending
  return <section className="workspace">
    <h1>Local workspace</h1>
    <p>Only connect a checkout you may modify. A shift sends the selected function and examples to your configured Tirion model.</p>
    <h2>Repositories</h2>
    <label>GitHub repository URL (optional)<br/>
      <input type="url" placeholder="https://github.com/owner/repository" value={repository} maxLength={180}
        onChange={e=>{setRepository(e.target.value);setConsent(false)}}/>
    </label>
    <p>Use a GitHub URL matching the clean checkout on this computer. Connecting uses no model requests.</p>
    <button disabled={sending||model?.busy} onClick={()=>void request('connect')}>Connect configured checkout</button>
    <p>{model?model.name+' · '+model.revision.slice(0,10):'Set NIGHTFIX_ROOT to your checkout before starting Vite. For a local example also set NIGHTFIX_CASE.'}</p>
    {error&&<p role="alert">{error}</p>}
    {model&&<>
      {model.languages.map(a=><p key={a.language}>{a.language} · {a.framework} plan · {a.tests} test files</p>)}
      <h2>Issues</h2>
      {model.issues.length===0&&<p>No eligible numeric regression examples at this revision.</p>}
      {model.issues.map(item=><label key={item.number}><input type="radio" name="issue" checked={number===item.number} onChange={()=>select(item.number)}/>
        #{item.number} · {item.file} · {item.file.endsWith('.ts')?'TypeScript':'JavaScript'} · {item.examples.length} cases</label>)}
      {current&&<pre>{current.examples.map(e=>'('+e.args.join(', ')+') → '+e.expected).join('\n')}</pre>}
      <h2>Shift settings</h2>
      <p>Omega {model.tools.omega?'installed':'missing'} · Tirion {model.tools.tirion?'installed':'missing'} · Provider balance unknown</p>
      <p>One job · Three model requests maximum · Local patch only</p>
      <label>Minutes <input type="number" min="1" max="60" value={minutes} onChange={e=>duration(e.target.valueAsNumber)}/></label>
      {model.tools.enabled?<label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>
        I have verified my own Tirion account on this computer and approve using its allowance for this run.</label>:
        <p>Preview only. To allow model calls, verify your own Tirion login and restart with NIGHTFIX_ALLOW_MODEL=1.</p>}
      <button disabled={!ready||!current||model.jobs.some(j=>j.number===number)} onClick={()=>void request('start')}>Start night shift</button>
      {model.busy&&<button onClick={()=>void request('cancel')}>Cancel</button>}
      <h2 aria-live="polite">{model.busy?'Live agent activity':'Run reports'}</h2>
      {model.jobs.length===0&&<p>No runs for this revision.</p>}
      {model.jobs.map(({patch,...job})=><article key={job.id}>
        <h3>#{job.number} · {job.status}</h3>
        <p>{new Date(job.created).toLocaleString()} · {job.spent}/{job.limit} calls reserved · SonarQube {job.sonar}</p>
        {job.stages.map(s=><p key={s.role}>{s.role} · {s.ms} ms</p>)}
        {job.testHash&&<p>Regression failed before repair · {job.testHash.slice(0,12)}</p>}
        {patch&&<><p>All supplied cases passed after repair. Review locally before applying.</p><pre>{patch}</pre>
          <a href={'data:text/plain;charset=utf-8,'+encodeURIComponent(patch)} download={job.id+'.patch'}>Download private patch</a></>}
        {model.tools.enabled&&['interrupted','checkpoint'].includes(job.status)&&Date.now()<job.deadline&&<button disabled={!ready} onClick={()=>void request('resume',job.number)}>Resume checkpoint</button>}
        <a href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(job,null,2))} download={job.id+'.json'}>Export report</a>
      </article>)}
    </>}
  </section>
}
