import type { ReactNode } from "react";
import { BarChart3 } from "lucide-react";

export const CHART_COLORS = {
  emerald: "#10B981",
  rose: "#EF4444",
  amber: "#F59E0B",
  slate: "#94A3B8",
  slateMuted: "#475569",
  white: "#E4E4E7",
  indigo: "#6366F1",
  sky: "#38BDF8",
  grid: "rgba(255,255,255,0.06)",
} as const;

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.07] pb-5">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
          {title}
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">{subtitle}</p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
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
      className={`rounded-lg border border-white/[0.07] bg-[#111318] ${className}`}
    >
      {children}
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
  tone?: "neutral" | "emerald" | "rose" | "amber";
}) {
  const valueColor =
    tone === "emerald"
      ? "text-[#10B981]"
      : tone === "rose"
        ? "text-[#EF4444]"
        : tone === "amber"
          ? "text-[#F59E0B]"
          : "text-zinc-100";

  const dotColor =
    tone === "emerald"
      ? "bg-[#10B981]"
      : tone === "rose"
        ? "bg-[#EF4444]"
        : tone === "amber"
          ? "bg-[#F59E0B]"
          : "bg-zinc-500";

  return (
    <div className="rounded-lg border border-white/[0.07] bg-[#111318] px-4 py-3.5 transition-colors hover:border-white/[0.15]">
      <div className="flex items-center gap-1.5">
        <span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} />
        <span className="text-[11px] font-medium tracking-wide text-zinc-400">
          {label}
        </span>
      </div>
      <div className={`num-mono mt-1.5 text-lg font-semibold tracking-tight ${valueColor}`}>
        {value}
      </div>
      {sub && (
        <div className="num-mono mt-0.5 truncate text-[11px] text-zinc-500">
          {sub}
        </div>
      )}
    </div>
  );
}

export function ChartCard({
  title,
  subtitle,
  right,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-col rounded-lg border border-white/[0.07] bg-[#111318] p-4 ${className}`}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-medium tracking-wide text-zinc-200">
            {title}
          </h3>
          {subtitle && (
            <p className="mt-0.5 text-[11px] text-zinc-500">{subtitle}</p>
          )}
        </div>
        {right}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

export function EmptyChartState({ message }: { message: string }) {
  return (
    <div className="flex h-44 flex-col items-center justify-center gap-2 rounded-md border border-dashed border-white/[0.07] bg-[#090A0D]/60 px-4 text-center">
      <BarChart3 className="h-4 w-4 text-zinc-600" />
      <p className="max-w-xs text-[11px] leading-relaxed text-zinc-500">
        {message}
      </p>
    </div>
  );
}

interface TooltipPayloadEntry {
  name?: string | number;
  value?: number | string;
  color?: string;
  dataKey?: string | number;
}

export function DarkChartTooltip({
  active,
  payload,
  label,
  valueFormatter,
}: {
  active?: boolean;
  payload?: readonly TooltipPayloadEntry[];
  label?: string | number;
  valueFormatter?: (value: number, name: string) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;

  return (
    <div className="rounded-md border border-white/[0.14] bg-[#0D0F14]/95 px-3 py-2 shadow-xl backdrop-blur-sm">
      {label !== undefined && label !== "" && (
        <div className="num-mono mb-1.5 border-b border-white/[0.07] pb-1 text-[11px] font-medium text-zinc-300">
          {String(label)}
        </div>
      )}
      <div className="space-y-1">
        {payload.map((entry, idx) => {
          const name = String(entry.name ?? entry.dataKey ?? "");
          const rawVal = Number(entry.value ?? 0);
          const formatted = valueFormatter
            ? valueFormatter(rawVal, name)
            : rawVal.toLocaleString();
          return (
            <div
              key={`${name}-${idx}`}
              className="flex items-center justify-between gap-4 text-[11px]"
            >
              <span className="flex items-center gap-1.5 text-zinc-400">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: entry.color ?? "#94A3B8" }}
                />
                {name}
              </span>
              <span className="num-mono font-medium text-zinc-100">
                {formatted}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
