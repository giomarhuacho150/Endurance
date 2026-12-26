interface ChestIconProps {
  color: string;
  accent?: string;
  size?: number;
  className?: string;
}

export function ChestIcon({
  color,
  accent,
  size = 28,
  className = "",
}: ChestIconProps) {
  const clasp = accent ?? color;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      {/* Lid */}
      <path
        d="M4.5 10.5C4.5 7.46 6.96 5 10 5H18C21.04 5 23.5 7.46 23.5 10.5V12.5H4.5V10.5Z"
        fill={color}
        fillOpacity="0.22"
        stroke={color}
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      {/* Body */}
      <path
        d="M5 12.5H23V20.5C23 21.88 21.88 23 20.5 23H7.5C6.12 23 5 21.88 5 20.5V12.5Z"
        fill={color}
        fillOpacity="0.12"
        stroke={color}
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      {/* Vertical iron bands */}
      <path
        d="M9.2 5.2V22.8M18.8 5.2V22.8"
        stroke={color}
        strokeOpacity="0.55"
        strokeWidth="1.4"
      />
      {/* Central lock gem */}
      <rect
        x="11.6"
        y="10.4"
        width="4.8"
        height="5.2"
        rx="1.3"
        fill="#08080A"
        stroke={clasp}
        strokeWidth="1.7"
      />
      <circle cx="14" cy="13" r="1.05" fill={clasp} />
    </svg>
  );
}
