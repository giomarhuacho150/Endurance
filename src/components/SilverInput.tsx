import { useLayoutEffect, useRef } from "react";
import { formatSilver } from "../lib/i18n";
import type { Language } from "../types/endurance";

const MAX_SILVER_DIGITS = 12;

interface SilverInputProps {
  value: number;
  onChange: (next: number) => void;
  language: Language;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  suffixLabel?: string;
  suffixClassName?: string;
  onBlur?: () => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  ariaLabel?: string;
}

function parseDigitsToSilver(digitsOnly: string): number {
  const parsed = Number(digitsOnly);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function SilverInput({
  value,
  onChange,
  language,
  placeholder = "0",
  autoFocus = false,
  className = "",
  suffixLabel,
  suffixClassName = "pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[11.5px] font-medium text-zinc-400",
  onBlur,
  onKeyDown,
  ariaLabel,
}: SilverInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingDigitsBeforeCursorRef = useRef<number | null>(null);

  const safeValue = Number.isSafeInteger(value) && value > 0 ? value : 0;
  const formattedValue = safeValue > 0 ? formatSilver(safeValue, language) : "";

  useLayoutEffect(() => {
    const targetDigits = pendingDigitsBeforeCursorRef.current;
    if (targetDigits === null) return;
    pendingDigitsBeforeCursorRef.current = null;

    const el = inputRef.current;
    if (!el || document.activeElement !== el) return;

    let pos = 0;
    let seen = 0;
    while (pos < formattedValue.length && seen < targetDigits) {
      if (/\d/.test(formattedValue[pos])) {
        seen += 1;
      }
      pos += 1;
    }
    el.setSelectionRange(pos, pos);
  }, [formattedValue]);

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value;
    const cursor = e.target.selectionStart ?? raw.length;
    // Reject invalid input instead of turning pasted negatives or exponents
    // into different payments, or silently discarding significant digits.
    if (!/^[\d\s.,]*$/.test(raw)) return;
    const rawDigits = raw.replace(/\D/g, "");
    if (rawDigits.replace(/^0+/, "").length > MAX_SILVER_DIGITS) return;
    const leadingZeros = rawDigits.match(/^0+/)?.[0].length ?? 0;
    const digitsBeforeCursor = raw.slice(0, cursor).replace(/\D/g, "").length;
    const nextValue = parseDigitsToSilver(rawDigits);

    pendingDigitsBeforeCursorRef.current =
      nextValue === 0 ? 0 : Math.max(0, digitsBeforeCursor - leadingZeros);
    onChange(nextValue);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const el = e.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;

    if (start !== null && end !== null && start === end) {
      if (e.key === "Backspace" && start > 0) {
        const charBefore = el.value[start - 1];
        if (charBefore === "." || charBefore === ",") {
          e.preventDefault();
          const digitsBefore = el.value.slice(0, start).replace(/\D/g, "");
          const digitsAfter = el.value.slice(start).replace(/\D/g, "");
          if (digitsBefore.length > 0) {
            const nextDigits = digitsBefore.slice(0, -1) + digitsAfter;
            const nextValue = parseDigitsToSilver(nextDigits);
            pendingDigitsBeforeCursorRef.current = Math.max(
              0,
              digitsBefore.length - 1,
            );
            onChange(nextValue);
          }
          onKeyDown?.(e);
          return;
        }
      }

      if (e.key === "Delete" && start < el.value.length) {
        const charAfter = el.value[start];
        if (charAfter === "." || charAfter === ",") {
          e.preventDefault();
          const digitsBefore = el.value.slice(0, start).replace(/\D/g, "");
          const digitsAfter = el.value.slice(start).replace(/\D/g, "");
          if (digitsAfter.length > 0) {
            const nextDigits = digitsBefore + digitsAfter.slice(1);
            const nextValue = parseDigitsToSilver(nextDigits);
            pendingDigitsBeforeCursorRef.current = digitsBefore.length;
            onChange(nextValue);
          }
          onKeyDown?.(e);
          return;
        }
      }
    }

    onKeyDown?.(e);
  }

  const inputElement = (
    <input
      ref={inputRef}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      autoFocus={autoFocus}
      aria-label={ariaLabel}
      value={formattedValue}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      onBlur={onBlur}
      placeholder={placeholder}
      className={className}
    />
  );

  if (!suffixLabel) {
    return inputElement;
  }

  return (
    <div className="relative">
      {inputElement}
      <span className={suffixClassName}>{suffixLabel}</span>
    </div>
  );
}
