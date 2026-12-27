import {
  useRef,
  type ComponentType,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  GripVertical,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import {
  CARD_TINTS,
  getCardTintPreset,
  type CardTint,
} from "../lib/layoutPrefs";
import type { Language } from "../types/pandora";

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="wl-animate-fade flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
      <div className="min-w-0">
        <h2 className="font-display text-[21px] font-semibold leading-tight tracking-tight text-zinc-100">
          {title}
        </h2>
        {subtitle && (
          <p className="mt-1 text-[13px] leading-snug text-zinc-400">
            {subtitle}
          </p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  );
}

export interface SubTabOption<T extends string> {
  id: T;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  badge?: string | number;
  badgeTone?: "neutral" | "gold" | "emerald" | "rose";
}

export function SubTabBar<T extends string>({
  tabs,
  activeTab,
  onChange,
  right,
}: {
  tabs: SubTabOption<T>[];
  activeTab: T;
  onChange: (id: T) => void;
  right?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08]">
      <div className="flex flex-wrap items-center gap-1" role="tablist">
        {tabs.map((tab) => {
          const active = tab.id === activeTab;
          const Icon = tab.icon;
          const badgeCls =
            tab.badgeTone === "rose"
              ? "bg-[#D9535F]/12 text-[#D9535F] border-[#D9535F]/28"
              : tab.badgeTone === "emerald"
                ? "bg-[#52B788]/12 text-[#52B788] border-[#52B788]/28"
                : "bg-white/[0.06] text-zinc-300 border-white/[0.09]";
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChange(tab.id)}
              className={`group relative inline-flex items-center gap-2 px-3.5 py-2.5 text-[13.5px] transition-colors ${
                active
                  ? "font-semibold text-white"
                  : "font-medium text-zinc-400 hover:bg-white/[0.03] hover:text-zinc-200"
              }`}
            >
              {Icon && (
                <Icon
                  className={`h-3.5 w-3.5 transition-colors ${
                    active
                      ? "text-zinc-100"
                      : "text-zinc-500 group-hover:text-zinc-300"
                  }`}
                />
              )}
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge !== "" && (
                <span
                  className={`tabular-nums rounded border px-1.5 py-0.5 text-[11px] font-medium leading-none ${badgeCls}`}
                >
                  {tab.badge}
                </span>
              )}
              {active && (
                <span className="absolute right-0 bottom-0 left-0 h-[2px] bg-zinc-100" />
              )}
            </button>
          );
        })}
      </div>
      {right && <div className="flex items-center gap-2 pb-2">{right}</div>}
    </div>
  );
}

export function Panel({
  children,
  className = "",
  tint = "neutral",
}: {
  children: ReactNode;
  className?: string;
  tint?: CardTint;
}) {
  const preset = getCardTintPreset(tint);
  return (
    <section
      className={`wl-animate-card relative rounded-lg border bg-[#111113]/84 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_8px_24px_rgba(0,0,0,0.34)] transition-colors duration-150 ${preset.panelBorderClass} ${className}`}
    >
      {preset.topGlowBackground && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
        >
          <div
            className="absolute inset-x-0 top-0 h-20"
            style={{ background: preset.topGlowBackground }}
          />
        </div>
      )}
      {children}
    </section>
  );
}

export interface MetricBandItem {
  label: string;
  value: string;
  sub?: string;
  title?: string;
  tone?: "neutral" | "gold" | "emerald" | "rose";
}

export function MetricBand({
  items,
  columns = 4,
  className = "",
}: {
  items: MetricBandItem[];
  columns?: 3 | 4 | 5;
  className?: string;
}) {
  const gridCols =
    columns === 3
      ? "grid-cols-1 sm:grid-cols-3 sm:divide-x"
      : columns === 5
        ? "grid-cols-2 lg:grid-cols-5 lg:divide-x"
        : "grid-cols-2 lg:grid-cols-4 lg:divide-x";

  return (
    <section
      className={`wl-animate-card overflow-hidden rounded-lg border border-white/[0.08] bg-[#111113]/84 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_8px_24px_rgba(0,0,0,0.34)] ${className}`}
    >
      <div
        className={`grid divide-y divide-white/[0.07] sm:divide-y-0 ${gridCols}`}
      >
        {items.map((item, idx) => {
          const valueColor =
            item.tone === "gold"
              ? "text-[#D4B475]"
              : item.tone === "emerald"
                ? "text-[#52B788]"
                : item.tone === "rose"
                  ? "text-[#D9535F]"
                  : "text-zinc-100";

          return (
            <div
              key={`${item.label}-${idx}`}
              className="px-4 py-3.5 transition-colors hover:bg-white/[0.02]"
            >
              <div className="truncate text-[12px] font-medium text-zinc-400">
                {item.label}
              </div>
              <div
                title={item.title}
                className={`font-display tabular-nums mt-1 truncate text-[22px] font-bold leading-snug tracking-tight ${valueColor}`}
              >
                {item.value}
              </div>
              {item.sub && (
                <div className="tabular-nums mt-0.5 truncate text-[12px] text-zinc-500">
                  {item.sub}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function KpiCard({
  label,
  value,
  sub,
  tone = "neutral",
}: {
  label: string;
  value: string;
  sub?: string;
  icon?: ComponentType<{ className?: string }>;
  tone?: "neutral" | "gold" | "emerald" | "rose";
}) {
  const valueColor =
    tone === "gold"
      ? "text-[#D4B475]"
      : tone === "emerald"
        ? "text-[#52B788]"
        : tone === "rose"
          ? "text-[#D9535F]"
          : "text-zinc-100";

  return (
    <div className="wl-animate-card rounded-lg border border-white/[0.08] bg-[#111113]/84 px-4 py-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-colors hover:border-white/[0.14]">
      <div className="truncate text-[12px] font-medium text-zinc-400">
        {label}
      </div>
      <div
        className={`font-display tabular-nums mt-1 truncate text-[22px] font-bold leading-snug tracking-tight ${valueColor}`}
      >
        {value}
      </div>
      {sub && (
        <div className="tabular-nums mt-0.5 truncate text-[12px] text-zinc-500">
          {sub}
        </div>
      )}
    </div>
  );
}

export function InlineEmptyState({
  message,
  action,
  className = "",
}: {
  message: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-[13px] text-zinc-400 ${className}`}
    >
      <span>{message}</span>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function CustomizeToggleButton({
  active,
  language,
  onToggle,
}: {
  active: boolean;
  language: Language;
  onToggle: () => void;
}) {
  const isEs = language === "es";
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={active}
      className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
        active
          ? "border-white/25 bg-zinc-100 text-zinc-950"
          : "border-white/[0.08] bg-white/[0.06] text-zinc-200 hover:bg-white/[0.11] hover:text-white"
      }`}
    >
      {active ? (
        <Check className="h-3.5 w-3.5" />
      ) : (
        <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-400" />
      )}
      <span>
        {active ? (isEs ? "Listo" : "Done") : isEs ? "Ordenar" : "Layout"}
      </span>
    </button>
  );
}

export function CustomizeBanner({
  language,
  canReset,
  onReset,
  onDone,
}: {
  language: Language;
  canReset: boolean;
  onReset: () => void;
  onDone: () => void;
}) {
  const isEs = language === "es";
  return (
    <div className="wl-animate-fade flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.1] bg-[#161619] px-4 py-2.5 text-[12.5px] text-zinc-200">
      <div className="flex items-center gap-2">
        <GripVertical className="h-4 w-4 shrink-0 text-zinc-400" />
        <span>
          {isEs
            ? "Arrastra o usa las flechas para ordenar los módulos y elige un acento."
            : "Drag or use arrows to reorder modules and pick an accent."}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={!canReset}
          onClick={onReset}
          className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px]"
        >
          <RotateCcw className="h-3.5 w-3.5 text-zinc-400" />
          <span>{isEs ? "Restaurar" : "Reset"}</span>
        </button>
        <button
          type="button"
          onClick={onDone}
          className="wl-btn-primary rounded-md px-3 py-1 text-[12px]"
        >
          {isEs ? "Listo" : "Done"}
        </button>
      </div>
    </div>
  );
}

export function CustomizableCard({
  cardId,
  title,
  tint,
  customizing,
  index,
  total,
  language,
  isDragging = false,
  isDragOver = false,
  onMoveUp,
  onMoveDown,
  onChangeTint,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  wrapperClassName = "",
  className = "",
  children,
}: {
  cardId: string;
  title: string;
  tint: CardTint;
  customizing: boolean;
  index: number;
  total: number;
  language: Language;
  isDragging?: boolean;
  isDragOver?: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onChangeTint: (tint: CardTint) => void;
  onDragStart: (cardId: string) => void;
  onDragOver: (cardId: string) => void;
  onDrop: (cardId: string) => void;
  onDragEnd: () => void;
  wrapperClassName?: string;
  className?: string;
  children: ReactNode;
}) {
  const isEs = language === "es";
  const allowDragRef = useRef(false);
  const preset = getCardTintPreset(tint);

  function handleDragStart(e: DragEvent<HTMLDivElement>) {
    if (!customizing) {
      e.preventDefault();
      return;
    }
    const target = e.target as HTMLElement | null;
    if (
      !allowDragRef.current &&
      target?.closest("button, input, select, textarea, a")
    ) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData("text/plain", cardId);
    } catch {
      /* ignore */
    }
    onDragStart(cardId);
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    if (!customizing) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    onDragOver(cardId);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    if (!customizing) return;
    e.preventDefault();
    onDrop(cardId);
  }

  return (
    <div
      draggable={customizing}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onDragEnd={() => {
        allowDragRef.current = false;
        onDragEnd();
      }}
      className={`transition-all duration-150 ${wrapperClassName} ${
        isDragging ? "scale-[0.99] opacity-55" : ""
      } ${
        isDragOver
          ? "rounded-lg ring-1 ring-white/35 ring-offset-2 ring-offset-[#09090B]"
          : ""
      }`}
    >
      <Panel tint={tint} className={className}>
        {customizing && (
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.08] bg-[#161619] px-4 py-2">
            <div className="flex items-center gap-2">
              <span
                data-drag-handle="true"
                onMouseDown={() => {
                  allowDragRef.current = true;
                }}
                onMouseUp={() => {
                  allowDragRef.current = false;
                }}
                title={isEs ? "Arrastra para mover" : "Drag to reorder"}
                className="inline-flex cursor-grab items-center gap-1.5 rounded px-1 py-0.5 text-zinc-200 transition-colors hover:bg-white/[0.06] active:cursor-grabbing"
              >
                <GripVertical className="h-4 w-4 text-zinc-400" />
                <span className="text-[12.5px] font-semibold">{title}</span>
              </span>

              <div className="ml-1 flex items-center gap-1">
                <button
                  type="button"
                  disabled={index === 0}
                  onClick={onMoveUp}
                  title={isEs ? "Subir" : "Move up"}
                  aria-label={isEs ? `Subir ${title}` : `Move ${title} up`}
                  className="rounded border border-white/[0.09] bg-white/[0.05] p-1 text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={index >= total - 1}
                  onClick={onMoveDown}
                  title={isEs ? "Bajar" : "Move down"}
                  aria-label={isEs ? `Bajar ${title}` : `Move ${title} down`}
                  className="rounded border border-white/[0.09] bg-white/[0.05] p-1 text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden text-[11.5px] font-medium text-zinc-400 sm:inline">
                {isEs ? preset.labelEs : preset.labelEn}
              </span>
              <div
                role="radiogroup"
                aria-label={isEs ? `Tono de ${title}` : `${title} tint`}
                className="flex items-center gap-1.5"
              >
                {CARD_TINTS.map((option) => {
                  const selected = option.id === tint;
                  const label = isEs ? option.labelEs : option.labelEn;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      title={label}
                      aria-label={label}
                      onClick={() => onChangeTint(option.id)}
                      className={`flex h-4 w-4 items-center justify-center rounded border transition-transform ${
                        selected
                          ? "scale-110 border-white ring-1 ring-white/40"
                          : "border-white/20 opacity-80 hover:scale-110 hover:opacity-100"
                      }`}
                      style={{ backgroundColor: option.swatch }}
                    >
                      {selected && (
                        <span className="h-1.5 w-1.5 rounded-full bg-[#09090B]" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
        {children}
      </Panel>
    </div>
  );
}
