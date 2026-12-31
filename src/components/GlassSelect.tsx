import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useAnchoredLayer } from "../lib/useAnchoredLayer";
import { useDismissLayer } from "../lib/shortcuts";

export type GlassSelectOption<T> = {
  value: T;
  label: string;
  iconSrc?: string;
  disabled?: boolean;
};

function caption({ label, iconSrc }: GlassSelectOption<unknown>) {
  return (
    <>
      {iconSrc && <img alt="" src={iconSrc} className="w-7 h-7 shrink-0 object-contain" />}
      <span className="min-w-0 flex-1 wrap-anywhere">{label}</span>
    </>
  );
}

export function GlassSelect<T extends string | number>({
  label, value, options, onChange, disabled, title, className = "w-full",
}: {
  label: string;
  value: T;
  options: readonly GlassSelectOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const selected = options.findIndex((o) => o.value === value);
  const open = active !== null && !disabled && !!options.length;
  const close = () => setActive(null);
  useDismissLayer(open, close, false);

  const firstEnabled = () => options.findIndex((o) => !o.disabled);
  const lastEnabled = () => {
    for (let i = options.length - 1; i >= 0; i -= 1) {
      if (!options[i].disabled) return i;
    }
    return -1;
  };
  const stepEnabled = (from: number, dir: 1 | -1) => {
    let idx = from;
    for (let tries = 0; tries < options.length; tries += 1) {
      const next = Math.max(0, Math.min(options.length - 1, idx + dir));
      if (!options[next]?.disabled) return next;
      if (next === idx) break;
      idx = next;
    }
    return from;
  };

  useLayoutEffect(() => {
    if (active !== null && (!open || active >= options.length)) close();
  }, [active, open, options.length]);

  useAnchoredLayer(open, trigger, menu, "menu");
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current!;
    const list = menu.current!;
    function outside(event: Event) {
      if (event.target instanceof Node && !button.contains(event.target) && !list.contains(event.target)) close();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open) menu.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  function choose(index: number) {
    const opt = options[index];
    if (!opt || opt.disabled) return;
    close();
    if (index !== selected) onChange(opt.value);
    trigger.current?.focus({ preventScroll: true });
  }

  const portalTarget = trigger.current?.closest("dialog") ?? document.body;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? id + "-" + active : undefined}
        disabled={disabled || firstEnabled() === -1}
        title={title}
        className={`endurance-press flex min-h-10 items-center gap-2.5 rounded-lg border border-white/[0.15] bg-white/[0.07] px-3 py-1.5 text-left text-[13px] font-medium text-white tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] hover:border-white/[0.24] hover:bg-white/[0.11] focus-visible:outline-white/80 aria-expanded:border-white/40 disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
        onClick={() => {
          if (open) close();
          else {
            const start = selected >= 0 && !options[selected]?.disabled ? selected : firstEnabled();
            if (start >= 0) setActive(start);
          }
        }}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          switch (event.key) {
            case "ArrowDown":
            case "ArrowUp": {
              const base = active ?? (selected >= 0 ? selected : 0);
              const next = stepEnabled(base, event.key === "ArrowDown" ? 1 : -1);
              if (!options[next]?.disabled) setActive(next);
              break;
            }
            case "Home": {
              const first = firstEnabled();
              if (first >= 0) setActive(first);
              break;
            }
            case "End": {
              const last = lastEnabled();
              if (last >= 0) setActive(last);
              break;
            }
            case "Enter":
            case " ":
              if (open) choose(active);
              else {
                const start = selected >= 0 && !options[selected]?.disabled ? selected : firstEnabled();
                if (start >= 0) setActive(start);
              }
              break;
            case "Escape":
              if (!open) return;
              close();
              break;
            case "Tab": close(); return;
            default: return;
          }
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {caption(options[selected] ?? { label: String(value), value })}
        <ChevronDown size={15} className={`shrink-0 text-zinc-300 wl-slide ${open ? "rotate-180" : ""}`} />
      </button>
      {open && createPortal(
        <div
          id={id}
          ref={menu}
          popover="manual"
          role="listbox"
          aria-label={label}
          onMouseDown={(event) => {
            // Keep keyboard focus on the combobox while allowing scrollbar drags.
            if (event.target !== event.currentTarget) event.preventDefault();
          }}
          className="fixed inset-auto z-50 m-0 overflow-y-auto overscroll-contain rounded-xl border border-white/[0.18] bg-[rgba(24,31,46,0.52)] backdrop-blur-2xl backdrop-saturate-150 p-1.5 text-[13px] font-medium text-white tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.24),0_20px_48px_rgba(6,10,18,0.34)] in-[dialog]:bg-[rgba(26,33,48,0.74)] endurance-options"
        >
          {options.map((option, i) => (
            <div
              key={option.value}
              role="option"
              id={id + "-" + i}
              aria-selected={i === selected}
              aria-disabled={option.disabled || undefined}
              className={`endurance-sunlight-hover relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 ${
                option.disabled
                  ? "cursor-not-allowed opacity-40"
                  : `cursor-pointer hover:bg-white/[0.11] ${i === selected ? "bg-white/[0.14] text-white" : active === i ? "bg-white/[0.08]" : ""}`
              }`}
              onClick={(event) => {
                event.preventDefault();
                choose(i);
              }}
            >
              {caption(option)}
              {i === selected && <Check size={15} className="shrink-0 text-zinc-100" />}
            </div>
          ))}
        </div>,
        portalTarget,
      )}
    </>
  );
}
