import { useId, type SVGProps } from "react";

export function FameIcon(props: SVGProps<SVGSVGElement>) {
  const wax = useId();
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      {...props}
    >
      <defs>
        <linearGradient id={wax} x1="0" x2=".6" y2="1">
          <stop stopColor="#FF9481" />
          <stop offset=".45" stopColor="#D93445" />
          <stop offset="1" stopColor="#851429" />
        </linearGradient>
      </defs>
      <path
        fill="#9F1E34"
        d="M7 11 2.5 21l4.3-1.6L9 23l3-10 3 10 2.3-3.6 4.2 1.6L17 11Z"
      />
      <path
        fill="#ED4F57"
        d="m7.6 14-3 5.2 2.6-1.1 2-3.5Zm8.8 0 3 5.2-2.6-1.1-2-3.5Z"
      />
      <path
        fill={`url(#${wax})`}
        stroke="#661026"
        strokeWidth=".8"
        d="M10 1.5Q12 .2 14 1.5l2.5.6 1.7 2.1 1.6 2.1-.1 2.7.1 2.4-1.9 2.2-1.6 2-2.6.4q-1.7 1.5-3.8 0l-2.5-.5-1.5-2-1.8-2.3.2-2.4-.1-2.6 1.7-2 1.6-2Z"
      />
      <circle
        cx="12"
        cy="8.8"
        r="5.6"
        fill="#A51631"
        stroke="#FF8777"
        strokeWidth=".85"
      />
      <path
        fill="#F16A60"
        d="M12 4.7 13 8l2.7.8L13 10l-1 3-1-3-2.7-1.2L11 8Z"
      />
    </svg>
  );
}
