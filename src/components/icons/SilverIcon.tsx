import { useId, type SVGProps } from "react";

export function SilverIcon(props: SVGProps<SVGSVGElement>) {
  const edge = useId();
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      {...props}
    >
      <defs>
        <linearGradient id={edge}>
          <stop stopColor="#828893" />
          <stop offset=".24" stopColor="#F4F4F5" />
          <stop offset=".55" stopColor="#A4AAB5" />
          <stop offset=".83" stopColor="#666D79" />
          <stop offset="1" stopColor="#C5C9D0" />
        </linearGradient>
      </defs>
      {[
        [1, 10],
        [1, 6],
        [1, 2],
        [9, 14],
      ].map(([x, y]) => (
        <g
          key={y}
          transform={`translate(${x} ${y})`}
          stroke="#434853"
          strokeWidth=".9"
        >
          <path fill={`url(#${edge})`} d="M0 2.7V6c0 3.7 14 3.7 14 0V2.7Z" />
          <ellipse cx="7" cy="2.8" rx="7" ry="2.8" fill="#C5CBD4" />
          <ellipse
            cx="7"
            cy="2.8"
            rx="4.6"
            ry="1.45"
            fill="#939AA7"
            stroke="#EFF1F4"
          />
          <path d="M3 5.4v2M5 5.8v2M11 5.4v2" opacity=".55" />
        </g>
      ))}
    </svg>
  );
}
