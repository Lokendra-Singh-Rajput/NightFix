const paths = {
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

export function Brand() {
  return <span className="brand">
    <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
      <path fill="#aeb6ff" d="M17 2a14 14 0 1 0 13 18A12 12 0 0 1 17 2Z"/>
      <path stroke="#74edcc" d="m15 13 4 4L29 6" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
    </svg>NightFix
  </span>
}

// Decorative masthead illustration, outside the chart's plotting area.
export function NightSky() {
  return <svg className="sky" viewBox="0 0 560 150" fill="none" aria-hidden="true">
    <defs>
      <radialGradient id="twilight" cx="60%" cy="94%" r="67%" gradientTransform="translate(0 -.62) scale(1 1.6)">
        <stop stopColor="#676db3"/><stop offset=".48" stopColor="#373d76"/><stop offset="1" stopColor="#171e38" stopOpacity="0"/>
      </radialGradient>
      <linearGradient id="peaks" x2="0" y2="1"><stop stopColor="#414c85"/><stop offset="1" stopColor="#131c37"/></linearGradient>
      <path id="pine" d="M0 0l-3 10h1l-3 6h2l-4 7h6v5h2v-5h6l-4-7h2l-3-6h1Z"/>
      <path id="spark" d="M0-4 1-1 4 0 1 1 0 4-1 1-4 0-1-1Z"/>
    </defs>
    <path fill="url(#twilight)" d="M0 0h560v150H0z"/>
    <g fill="#d7deff">
      {Array.from({ length: 54 }, (_, n) => <circle key={n} cx={60 + n * 137 % 475} cy={9 + n * n * 13 % 91}
        r={n % 7 === 0 ? 1.15 : .7} opacity={.25 + n % 5 * .14}/>)}
      <use href="#spark" x="230" y="34"/><use href="#spark" x="416" y="49"/><use href="#spark" x="148" y="79"/>
      <path d="M343 22a25 25 0 1 0 25 36 23 23 0 0 1-25-36" fill="#f3ecd9"/>
    </g>
    <path stroke="#909fea" opacity=".6" d="m248 54 33-18m142-12 14-7"/>
    <path fill="url(#peaks)" stroke="#838ecc" strokeWidth=".6" d="m0 136 87-28 14 3 49-17 17 3 39-18 13 6 42-20 17 11 10 1 28 19 6-3 21 7 21-12 12 2 50-27 16 11 12-4 41 21 65 12v47H0Z"/>
    <path fill="#7786c5" opacity=".55" d="m261 65-23 21 18-9 4 4 13 3-6-8 21 1-10-1Zm165-2-25 23 24-11 17-1Z"/>
    <path fill="#202b50" d="m0 130 109-22 24 5 63-21 24 6 17-5 28 12 23-7 31 11 68-22 50 13 123-23v73H0Z"/>
    <path fill="#121b33" d="M0 109q120-20 260 15l36-2 29 5 77-23 28 2 65-22 65-2v68H0Z"/>
    <g fill="#0b1121">{Array.from({ length: 95 }, (_, n) => {
      const x = n * 6, h = .29 + (n * 17 % 11) * .043 + Math.abs(x - 293) / 370
      return <use key={n} href="#pine" transform={`translate(${x} ${146 - h * 22 - Math.abs(x - 293) * .14}) scale(${h})`}/>
    })}</g>
    <path fill="#0b1121" d="m0 100 160 22 140 19 260-40v49H0Z"/>
  </svg>
}
