import { memo } from "react";

// Fixed positions keep the star field still as the schedule advances.
let seed = 489;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const stars = Array.from({ length: 190 }, (_, i) => (
  <circle
    key={i}
    cx={random() * 610 + 38}
    cy={random() * 289 + 5}
    r={i % 16 ? 0.75 : 1.5}
    opacity={0.1 + random() * 0.65}
  />
));
const dust = Array.from({ length: 230 }, (_, i) => {
  const angle = random() * Math.PI * 2;
  const radius = 107 + random() * 34;
  return (
    <circle
      key={i}
      cx={Math.cos(angle) * radius}
      cy={Math.sin(angle) * radius}
      r={i % 4 ? 0.65 : 1.2}
      opacity={0.15 + random() * 0.63}
    />
  );
});
const grid = Array.from({ length: 9 }, (_, i) => (
  <g key={i}>
    <ellipse rx={(i + 1) * 10} ry="94" />
    <ellipse ry={(i + 1) * 10} rx="94" />
  </g>
));
function glow(x: number, y: number, r: number) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <circle r={r * 5} fill="url(#halo)" />
      <circle r={r} fill="#caffff" stroke="#59fbe2" strokeWidth="2" />
    </g>
  );
}

export const Orbit = memo(function Orbit({ percent }: { percent: number | null }) {
  const value = percent ?? 0;
  return (
    <svg
      className="orbit"
      viewBox="0 0 640 300"
      role="img"
      aria-label={percent === null ? "ADA vesting" : `${percent}% vested`}
    >
      <defs>
        <radialGradient id="halo">
          <stop stopColor="#76ffed" />
          <stop offset=".25" stopColor="#13efdf" stopOpacity=".5" />
          <stop offset="1" stopColor="#25deef" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="planet" cx=".45" cy=".53" r=".58">
          <stop stopColor="#081529" />
          <stop offset=".67" stopColor="#09253b" />
          <stop offset=".85" stopColor="#10465a" />
          <stop offset=".96" stopColor="#29858a" />
          <stop offset="1" stopColor="#91fff1" />
        </radialGradient>
        <linearGradient id="ring" x1="0" x2="1" y1="0" y2="1">
          <stop stopColor="#4273ef" />
          <stop offset=".38" stopColor="#3fceff" />
          <stop offset="1" stopColor="#73ffcf" />
        </linearGradient>
        <linearGradient id="trail">
          <stop stopColor="#52e6ff" stopOpacity=".15" />
          <stop offset=".35" stopColor="#6ef5ff" />
          <stop offset=".65" stopColor="#62fcd3" />
          <stop offset="1" stopColor="#39d7ec" stopOpacity=".12" />
        </linearGradient>
        <filter id="bloom" x="-80%" y="-80%" width="260%" height="260%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>
      <g fill="#8bcfed">{stars}</g>
      <g transform="translate(348 150)">
        <g fill="none" stroke="#479eb9">
          <ellipse rx="285" ry="73" transform="rotate(-21)" opacity=".35" strokeDasharray="2 6" />
          <ellipse rx="227" ry="80" transform="rotate(18)" opacity=".24" />
          <ellipse rx="263" ry="62" transform="rotate(-16)" opacity=".52" />
          <ellipse rx="199" ry="124" transform="rotate(-15)" opacity=".26" strokeDasharray="3 8" />
          <circle r="132" strokeDasharray="1 7" strokeWidth="3" />
          <circle r="117" opacity=".52" />
        </g>
        <g fill="#67e3fc">{dust}</g>
        <circle r="95" fill="url(#planet)" stroke="#60d8df" />
        <g fill="none" stroke="#70dced" strokeWidth=".65" opacity=".19" transform="rotate(-16)">
          {grid}
        </g>
        <circle r="101" fill="none" stroke="#24425d" strokeWidth="5" />
        <g transform="rotate(-90)" stroke="url(#ring)" fill="none" strokeLinecap="round">
          <circle
            r="101"
            pathLength="100"
            strokeDasharray={`${value} 100`}
            strokeWidth="12"
            filter="url(#bloom)"
            opacity=".85"
          />
          <circle r="101" pathLength="100" strokeDasharray={`${value} 100`} strokeWidth="5" />
        </g>
        <g transform={`rotate(${value * 3.6})`}>{glow(0, -101, 5)}</g>
        <g transform="rotate(-16)">
          <path
            d="M-263 0A263 62 0 0 0 263 0"
            stroke="url(#trail)"
            strokeWidth="4"
            fill="none"
            filter="url(#bloom)"
          />
          <path d="M-263 0A263 62 0 0 0 263 0" stroke="url(#trail)" strokeWidth="1.5" fill="none" />
          {glow(182, 44.8, 5)}
          {glow(-212, -36.7, 3)}
        </g>
        <g fill="#fff" textAnchor="middle">
          <text y="2" fontWeight="650" fontSize="48" letterSpacing="-2.5">
            {percent === null ? "—" : `${percent}%`}
          </text>
          <text y="27" fontSize="12" letterSpacing="2.8" fontWeight="600" fill="#a5f5eb">
            VESTED
          </text>
        </g>
      </g>
    </svg>
  );
});
