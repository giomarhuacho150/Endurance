interface AstraToggleProps {
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  ariaLabel: string;
  onChange: () => void;
  className?: string;
}

const SPARKLES = [
  { x: 9, y: 7, size: 7, delay: "0s", dur: "2.4s", kind: "star" },
  { x: 18, y: 15, size: 5.5, delay: "0.7s", dur: "2.9s", kind: "star" },
  { x: 14, y: 5, size: 2, delay: "0.35s", dur: "2.2s", kind: "dot" },
  { x: 24, y: 9, size: 6, delay: "1.15s", dur: "3.1s", kind: "star" },
  { x: 7, y: 18, size: 1.8, delay: "1.5s", dur: "2.6s", kind: "dot" },
  { x: 22, y: 19, size: 2, delay: "0.95s", dur: "3.4s", kind: "dot" },
] as const;

export function AstraToggle({
  checked,
  disabled = false,
  busy = false,
  ariaLabel,
  onChange,
  className = "",
}: AstraToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={ariaLabel}
      aria-checked={checked}
      aria-busy={busy || undefined}
      disabled={disabled}
      onClick={onChange}
      className={`astra-toggle relative inline-flex h-7 w-[52px] shrink-0 cursor-pointer items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ice disabled:cursor-not-allowed disabled:opacity-55 ${className}`}
    >
      <span aria-hidden="true" className="astra-toggle-fill" />
      <span aria-hidden="true" className="astra-sparkles">
        {SPARKLES.map((sp, i) =>
          sp.kind === "star" ? (
            <svg
              key={i}
              viewBox="0 0 12 12"
              width={sp.size}
              height={sp.size}
              className={`astra-sparkle astra-sparkle-${i}`}
              style={{
                left: `${sp.x}px`,
                top: `${sp.y}px`,
                animationDelay: sp.delay,
                animationDuration: sp.dur,
              }}
            >
              <path
                d="M6 0.4C6.45 3.6 8.4 5.55 11.6 6C8.4 6.45 6.45 8.4 6 11.6C5.55 8.4 3.6 6.45 0.4 6C3.6 5.55 5.55 3.6 6 0.4Z"
                fill="currentColor"
              />
            </svg>
          ) : (
            <span
              key={i}
              className={`astra-sparkle-dot astra-sparkle-${i}`}
              style={{
                left: `${sp.x}px`,
                top: `${sp.y}px`,
                width: `${sp.size}px`,
                height: `${sp.size}px`,
                animationDelay: sp.delay,
                animationDuration: sp.dur,
              }}
            />
          ),
        )}
      </span>
      <span
        aria-hidden="true"
        className={`astra-toggle-thumb ${busy ? "motion-safe:animate-pulse" : ""}`}
      />
    </button>
  );
}
