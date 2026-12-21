const paths = {
  overview: 'M4 20v-7m8 7V8m8 12V3',
  play: 'M5 4q0-2 2-1l13 8q2 1 0 2L7 21q-2 1-2-1Z',
  shield: 'M12 2 2 7v5q1 8 10 10 9-2 10-10V7ZM8 12l3 3 5-6',
  share: 'M12 16V2M7 7l5-5 5 5M3 10v11h18V10',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  check: 'm5 12 4 4L19 6',
  verified: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0m-13 0 3 3 5-6',
  eye: 'M2 12Q12-3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  calendar: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M3 10h18M8 3v4m8-4v4',
  repo: 'M5 19V5a2 2 0 0 1 2-2h12v14H7a2 2 0 0 0 0 4h12v-4M9 6v1m0 3v1',
  commit: 'M2 12h5m10 0h5m-5 0a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
  external: 'M6 18 18 6M7 6h11v11',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4',
  right: 'm9 6 6 6-6 6', left: 'm15 6-6 6 6 6', down: 'm6 9 6 6 6-6', close: 'm6 6 12 12M6 18 18 6',
  copy: 'M10 9h9q2 0 2 2v8q0 2-2 2h-9q-2 0-2-2v-8q0-2 2-2M4 15H3V3h12v2',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.5',
  branch: 'M7 8v8m10-8v1q0 3-3 3h-4q-3 0-3 3M9 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M19 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M9 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  code: 'm7 7-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  history: 'M3 5v5h5M3 10a9 9 0 1 1 1 7M12 7v5l3 2',
}
export function Icon({ name, size = 17 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden="true"><path d={paths[name]}/></svg>
}

export function Wave() {
  return <svg className="wave" aria-hidden="true" viewBox="0 0 900 300" preserveAspectRatio="none" fill="none">
    <defs>
      <linearGradient id="silk">
        <stop stopColor="#6faa57" stopOpacity="0"/>
        <stop offset=".38" stopColor="#a3f78a"/>
        <stop offset=".72" stopColor="#78df87"/>
        <stop offset="1" stopColor="#bcff99"/>
      </linearGradient>
    </defs>
    {Array.from({length:56},(_,i)=>{
      const t=i/55
      return <path key={i} stroke="url(#silk)" strokeWidth=".85" opacity={.28+.54*t*t}
        d={`M0 ${195-90*t} C 190 ${-270+275*t} ${360-40*t} ${390-330*t} 535 ${162+98*t}
          S 765 ${102+300*t} 970 ${75-78*t}`}/>
    })}
  </svg>
}
