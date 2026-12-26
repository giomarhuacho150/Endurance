import type { ComponentType, ReactNode } from "react";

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
    <div className="wl-animate-fade flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
      <div className="min-w-0">
        <h2 className="text-[20px] font-semibold leading-tight tracking-tight text-[#FAFAFA]">
          {title}
        </h2>
        {subtitle && (
          <p className="mt-1 text-[13px] leading-relaxed text-[#98989F]">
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
              ? "bg-[#F87171]/15 text-[#F87171] border-[#F87171]/25"
              : tab.badgeTone === "emerald"
                ? "bg-[#34D399]/15 text-[#34D399] border-[#34D399]/25"
                : tab.badgeTone === "gold"
                  ? "bg-[#E2B866]/15 text-[#E2B866] border-[#E2B866]/25"
                  : "bg-white/[0.06] text-[#98989F] border-white/[0.08]";
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChange(tab.id)}
              className={`group relative inline-flex items-center gap-2 px-3.5 py-2.5 text-[13.5px] font-medium transition-colors ${
                active
                  ? "text-[#FAFAFA]"
                  : "text-[#8E8E93] hover:text-[#FAFAFA]"
              }`}
            >
              {Icon && (
                <Icon
                  className={`h-4 w-4 transition-transform duration-150 group-hover:scale-110 ${
                    active ? "text-[#FAFAFA]" : "text-[#8E8E93] group-hover:text-[#FAFAFA]"
                  }`}
                />
              )}
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge !== "" && (
                <span
                  className={`tabular-nums rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-none ${badgeCls}`}
                >
                  {tab.badge}
                </span>
              )}
              {active && (
                <span className="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-[#FAFAFA]" />
              )}
            </button>
          );
        })}
      </div>
      {right && <div className="pb-2">{right}</div>}
    </div>
  );
}

export function Panel({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`wl-animate-card rounded-2xl border border-white/[0.08] border-t-white/[0.12] bg-[#0D0D10]/70 shadow-[0_12px_36px_rgba(0,0,0,0.32),inset_0_1px_0_rgba(255,255,255,0.04)] backdrop-blur-xl ${className}`}
    >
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
      className={`wl-animate-card overflow-hidden rounded-2xl border border-white/[0.08] border-t-white/[0.12] bg-[#0D0D10]/70 shadow-[0_12px_36px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.04)] backdrop-blur-xl ${className}`}
    >
      <div
        className={`grid divide-y divide-white/[0.06] sm:divide-y-0 ${gridCols}`}
      >
        {items.map((item, idx) => {
          const valueColor =
            item.tone === "gold"
              ? "text-[#E2B866]"
              : item.tone === "emerald"
                ? "text-[#34D399]"
                : item.tone === "rose"
                  ? "text-[#F87171]"
                  : "text-[#FAFAFA]";

          return (
            <div
              key={`${item.label}-${idx}`}
              className="px-5 py-4 transition-colors hover:bg-white/[0.02]"
            >
              <div className="truncate text-[11.5px] font-medium tracking-wide text-[#98989F]">
                {item.label}
              </div>
              <div
                title={item.title}
                className={`tabular-nums mt-1.5 truncate text-[24px] font-semibold leading-snug tracking-tight ${valueColor}`}
              >
                {item.value}
              </div>
              {item.sub && (
                <div className="tabular-nums mt-1 truncate text-[12px] text-[#8E8E93]">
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
      ? "text-[#E2B866]"
      : tone === "emerald"
        ? "text-[#34D399]"
        : tone === "rose"
          ? "text-[#F87171]"
          : "text-[#FAFAFA]";

  return (
    <div className="wl-animate-card rounded-2xl border border-white/[0.08] border-t-white/[0.12] bg-[#0D0D10]/70 px-5 py-4 shadow-[0_8px_28px_rgba(0,0,0,0.26)] backdrop-blur-xl transition-colors hover:border-white/[0.14]">
      <div className="truncate text-[11.5px] font-medium tracking-wide text-[#98989F]">
        {label}
      </div>
      <div
        className={`tabular-nums mt-1.5 truncate text-[24px] font-semibold leading-snug tracking-tight ${valueColor}`}
      >
        {value}
      </div>
      {sub && (
        <div className="tabular-nums mt-1 truncate text-[12px] text-[#8E8E93]">
          {sub}
        </div>
      )}
    </div>
  );
}
