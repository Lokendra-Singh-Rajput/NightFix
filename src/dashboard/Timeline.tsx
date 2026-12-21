import { useRef, useState } from 'react'
import { clock, duration, timestamp, type Report, type Zone } from './report.ts'
import { Icon } from './art.tsx'

export function Timeline({ report, zone }: { report: Report; zone: Zone }) {
  const { start, end, monitored, repairs, polls, local, polling, planning, wait } = report
  const [pinned, pin] = useState<number | null>(null)
  const [preview, peek] = useState<number | null>(null)
  const markerRefs = useRef<(HTMLButtonElement | null)[]>([])
  const position = (at: number) => `${100 * (at - start) / monitored}%`
  const ticks = [start]
  for (let at = start + 3600000; at < end - 1800000; at += 3600000) ticks.push(at)
  ticks.push(end)
  const last = repairs.at(-1)
  const markers = [
    ...polls.map(({ start, end, period, gate }, index) => ({ start, end, kind: 'poll', label: `Poll ${index + 1}`,
      detail: gate ? `${period} · PR #${gate.pr} · ${gate.quality}` : period })),
    ...repairs.map(({ start, end, rule, status }) => ({ start, end, kind: 'work', label: `Rule ${rule}`,
      detail: status.replace('_', ' ') })),
  ].sort((a, b) => a.start - b.start)
  const active = preview ?? pinned
  const selected = active === null ? null : markers[active]
  const summary = [ ['wait', 'Scheduled wait', wait], ['poll', 'Polling', polling],
    ['plan', 'Planning', planning], ['work', 'Local work', local] ] as const
  function move(index: number) {
    const next = (index + markers.length) % markers.length
    peek(null)
    pin(next)
  }
  function reset() { peek(null); pin(null) }
  return <section className="timeline" aria-labelledby="timeline-heading" onKeyDown={e => {
    if (e.key === 'Escape') reset()
  }}>
    <div className="line heading">
      <h2 id="timeline-heading">Watch timeline</h2>
      <span className="range mono">{clock(start, zone)} – {clock(end, zone)} {zone}</span>
    </div>
    <p className="sr" id="instructions">Poll markers show start times. Bars show local repair durations. Use left and right arrows to inspect events, Enter to select, Escape to reset.</p>
    <div className="plot" role="group" aria-label="Polls and local repairs" aria-describedby="instructions">
      {ticks.map((at, i) => <span key={at} className={`tick ${i % 2 && at !== end ? 'minor' : ''}`} style={{ left: position(at) }}>
        <span className="mono">{clock(at, zone, false)}</span>
      </span>)}
      <div className="track"/>
      {report.events.filter(e => e.type === 'planning').map(e => {
        const intent = repairs.find(r => r.start >= e.at)!
        return <span key={e.at} className="planning" style={{ left: position(e.at), width: position(start + intent.start - e.at) }}/>
      })}
      {last && <div className="milestone" style={{ left: position(last.end) }}>
        <span><b>{clock(last.end, zone, false)}</b> Local work ended</span>
      </div>}
      {markers.map(({ start: from, end: to, label, kind, detail }, i) =>
        <button key={i} ref={el => { markerRefs.current[i] = el }} type="button"
          className={`marker ${kind} ${active === i ? 'highlight' : ''}`}
          aria-label={`${label}, ${timestamp(from, zone)} ${zone}, ${duration(to - from)}, ${detail}`}
          aria-pressed={pinned === i} tabIndex={i === (pinned ?? 0) ? 0 : -1}
          style={{ left: position(from), width: kind === 'work' ? `${100 * (to - from) / monitored}%` : undefined }}
          onPointerEnter={e => { if (e.pointerType === 'mouse') peek(i) }} onPointerLeave={() => peek(null)}
          onFocus={() => peek(i)} onBlur={() => peek(null)} onClick={() => { peek(null); pin(pinned === i ? null : i) }}
          onKeyDown={e => {
            const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: markers.length - 1 }[e.key]
            if (next !== undefined) {
              e.preventDefault()
              move(next)
              markerRefs.current.at(next % markers.length)?.focus()
            }
          }}/>) }
    </div>
    <div className="inspector line">
      {selected ? <div className="selection" aria-live="polite">
        <strong>{selected.label}</strong><span>{timestamp(selected.start, zone)} – {clock(selected.end, zone)}</span>
        <span>{duration(selected.end - selected.start)}</span><span>{selected.detail}</span>
      </div> : <ul className="legend">
        {summary.map(([kind, label, ms]) => <li key={kind}><i className={kind}/>{label} <b>{duration(Math.round(ms / 100) * 100)}</b></li>)}
      </ul>}
      <div className="controls">
        {pinned !== null && <button aria-label="Return to time breakdown" onClick={reset}><Icon name="close"/></button>}
        <button aria-label="Previous timeline event" onClick={() => move((active ?? 0) - 1)}><Icon name="left"/></button>
        <button aria-label="Next timeline event" onClick={() => move((active ?? -1) + 1)}><Icon name="right"/></button>
      </div>
    </div>
  </section>
}
