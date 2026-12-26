export default function Network() {
  return <svg className="network" viewBox="0 0 560 310" aria-hidden="true">
    <defs>
      <linearGradient id="glass" x2="1" y2=".8">
        <stop stopColor="#74f6dc" stopOpacity=".64"/><stop offset=".45" stopColor="#168c93" stopOpacity=".84"/><stop offset="1" stopColor="#092b47" stopOpacity=".96"/>
      </linearGradient>
      <linearGradient id="side"><stop stopColor="#0c474e"/><stop offset=".49" stopColor="#1b928e"/><stop offset=".51" stopColor="#0d4e5e"/><stop offset="1" stopColor="#081c31"/></linearGradient>
      <linearGradient id="wire"><stop stopColor="#5cf5d6" stopOpacity="0"/><stop offset=".52" stopColor="#8fffe3"/><stop offset="1" stopColor="#57c5ed" stopOpacity=".06"/></linearGradient>
      <radialGradient id="light"><stop stopColor="#42fbe1" stopOpacity=".35"/><stop offset="1" stopColor="#18cea8" stopOpacity="0"/></radialGradient>
      <pattern id="mesh" width="64" height="32" patternUnits="userSpaceOnUse"><path d="M0 0 64 32M64 0 0 32" stroke="#6fb8c1" strokeWidth=".65" opacity=".24"/></pattern>
      <radialGradient id="shade"><stop stopColor="white"/><stop offset="1"/></radialGradient>
      <mask id="fade"><ellipse cx="270" cy="159" rx="302" ry="156" fill="url(#shade)"/></mask>
      <g id="plate" strokeLinejoin="round">
        <path d="M-98 0v16q0 5 9 10l78 39q11 5 22 0l78-39q9-5 9-10V0" fill="url(#side)" stroke="#37a79e"/>
        <path d="M-90 -7 -11 -47Q0 -52 11 -47L90 -7Q106 0 90 8L11 48Q0 53 -11 48L-90 8Q-106 0 -90 -7Z" fill="url(#glass)" stroke="#85fce1"/>
        <path d="M-88 15 -54 32" stroke="#80fbe7" strokeWidth="2" strokeLinecap="round"/>
        {[21,29,37].map(x=><circle key={x} cx={x} cy={56-x/2} r="1.55" fill="#98ffe8"/>)}
      </g>
      <g id="node">
        <ellipse rx="24" ry="13" fill="url(#light)"/><path d="M-11 0 0 -6 11 0 0 6Z" fill="#14494d" stroke="#60cfbe"/><circle r="3.2" fill="#a5ffea"/>
      </g>
    </defs>
    <g mask="url(#fade)"><path fill="url(#mesh)" d="M0 0h560v310H0z"/></g>
    <ellipse cx="271" cy="172" rx="199" ry="117" fill="url(#light)"/>
    <g fill="none" stroke="url(#wire)" strokeWidth="1.4">
      <path d="M-12 98 96 152 157 152 267 207 407 137 448 137 548 87"/>
      <path d="M5 261 117 205 117 183 249 117 366 175 393 175 556 257"/>
      <path d="M32 52 188 130 188 158 267 198 460 294"/>
      <path d="M75 295 267 199 370 147 370 111 501 46"/>
    </g>
    {[[96,152],[117,205],[408,137],[450,204],[169,248],[421,86]].map(([x,y])=><use key={x} href="#node" x={x} y={y}/>)}
    <g transform="translate(267 166)">
      <use href="#plate" y="16"/><use href="#plate" y="-17"/><use href="#plate" y="-51"/>
      <path d="M-29 -55 0 -70 29 -55 0 -40Z M-29 -45 0 -30 29 -45" fill="none" stroke="#c4fff1" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round"/>
    </g>
    {[[-83,30],[40,0],[76,33],[-39,-18]].map(([x,y])=><g key={x} transform={`translate(${267+x} ${53+y})`}><path d="M0 0v38" stroke="#77dfc4" strokeDasharray="2 5" opacity=".5"/><circle r="2" fill="#87fbe2"/></g>)}
  </svg>;
}
