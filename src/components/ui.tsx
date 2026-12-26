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
      className={`wl-animate-card rounded-2xl border border-white/[0.08] bg-[#111113]/76 shadow-[0_8px_30px_rgba(0,0,0,0.28)] backdrop-blur-md ${className}`}
    >
      {children}
    </section>
  );
}

export function KpiCard({
  label,
  value,
  sub,
  icon: Icon,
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

  const iconColor =
    tone === "gold"
      ? "text-[#E2B866]"
      : tone === "emerald"
        ? "text-[#34D399]"
        : tone === "rose"
          ? "text-[#F87171]"
          : "text-[#A1A1AA]";

  return (
    <div className="wl-animate-card group rounded-2xl border border-white/[0.08] bg-[#111113]/76 px-4 py-3.5 shadow-[0_6px_24px_rgba(0,0,0,0.24)] backdrop-blur-md transition-all duration-200 hover:-translate-y-0.5 hover:border-white/[0.16] hover:bg-[#17171A]/82">
      <div className="flex items-center justify-between gap-2">
        <div className="truncate text-[12px] font-medium text-[#98989F]">
          {label}
        </div>
        {Icon && (
          <Icon
            className={`h-4 w-4 shrink-0 transition-transform duration-150 group-hover:scale-110 ${iconColor}`}
          />
        )}
      </div>
      <div
        className={`tabular-nums mt-1.5 truncate text-[22px] font-semibold leading-tight tracking-tight ${valueColor}`}
      >
        {value}
      </div>
      {sub && (
        <div className="tabular-nums mt-1 truncate text-[12px] text-[#98989F]">
          {sub}
        </div>
      )}
    </div>
  );
}
