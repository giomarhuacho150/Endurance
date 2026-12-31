interface AstraToggleProps {
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  ariaLabel: string;
  onChange: () => void;
  className?: string;
}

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
      <span
        aria-hidden="true"
        className={`astra-toggle-thumb ${busy ? "motion-safe:animate-pulse" : ""}`}
      />
    </button>
  );
}
