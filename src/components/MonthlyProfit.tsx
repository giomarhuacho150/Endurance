import { useEffect, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "../lib/tauri";
import { formatCompactFame, formatSilver } from "../lib/i18n";
import type { AlbionServer, FarmingMonth, Language } from "../types/pandora";

type Metric = "estimated_silver" | "fame";

export function MonthlyProfit({
  server,
  player,
  language,
}: {
  server: AlbionServer;
  player: string;
  language: Language;
}) {
  const es = language === "es";
  const locale = es ? "es-ES" : "en-US";
  const today = new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState(today);
  const [metric, setMetric] = useState<Metric>("estimated_silver");
  const [hover, setHover] = useState<number | null>(null);
  const [result, setResult] = useState<FarmingMonth | null>();
  const first = new Date(month + "-01T00:00:00Z");
  const shift = (offset: number) => {
    const date = new Date(first);
    date.setUTCMonth(date.getUTCMonth() + offset);
    setResult(undefined);
    setHover(null);
    setMonth(date.toISOString().slice(0, 7));
  };

  useEffect(() => {
    let active = true;
    const load = () =>
      api.getFarmingMonth(server, player, month).then(
        (data) => {
          if (active) setResult(data);
        },
        () => {
          if (active) setResult((prev) => prev ?? null);
        },
      );
    void load();
    const timer = month === today ? setInterval(load, 30000) : undefined;
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [month, today, server, player]);

  const days = result?.days ?? [];
  const best = days.reduce<(typeof days)[number] | undefined>(
    (top, d) => (!top || d.estimated_silver > top.estimated_silver ? d : top),
    undefined,
  );
  const silver = result?.estimated_silver ?? 0;
  const number = (n?: number | null) =>
    n == null ? "—" : formatSilver(n, language);
  const dates = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const series = Array.from({ length: dates }, (_, i) =>
    days.find((d) => Number(d.date_utc.slice(-2)) === i + 1),
  );
  const max = Math.max(1, ...days.map((d) => d[metric] ?? 0));
  const label = first
    .toLocaleDateString(locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    })
    .replace(" de ", " ");
  const dateLabel = (index: number) =>
    new Date(
      Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), index + 1),
    ).toLocaleDateString(locale, {
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    });
  const selected = hover === null ? null : series[hover];
  const unknown = es ? "Sin registro" : "Unrecorded";
  const partial = days.some((d) => d.fame === null);
  const money = es ? "Plata" : "Silver",
    fame = es ? "Fama" : "Fame";
  return (
    <section className="wl-animate-fade tabular-nums">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="wl-btn-secondary rounded-md p-1.5"
            aria-label={es ? "Mes anterior" : "Previous month"}
            onClick={() => shift(-1)}
          >
            <ChevronLeft size={17} />
          </button>
          <h2 className="w-44 text-center text-lg font-semibold capitalize">
            {label}
          </h2>
          <button
            type="button"
            className="wl-btn-secondary rounded-md p-1.5"
            aria-label={es ? "Mes siguiente" : "Next month"}
            disabled={month >= today}
            onClick={() => shift(1)}
          >
            <ChevronRight size={17} />
          </button>
          {!!days.length && (
            <span className="ml-3 text-xs text-zinc-400">
              {days.length}{" "}
              {es
                ? days.length === 1
                  ? "día registrado"
                  : "días registrados"
                : "recorded days"}{" "}
              · UTC
            </span>
          )}
        </div>
        <div className="flex rounded-lg border border-white/[0.08] bg-[#111114] p-1">
          {(["estimated_silver", "fame"] as const).map((m) => (
            <button
              type="button"
              key={m}
              aria-pressed={metric === m}
              onClick={() => setMetric(m)}
              className="rounded-md px-4 py-1.5 text-xs font-semibold text-zinc-400 hover:text-white aria-pressed:bg-white/10 aria-pressed:text-white"
            >
              {m === "fame" ? fame : money}
            </button>
          ))}
        </div>
      </header>
      {!result || !best ? (
        <div
          role="status"
          className="my-5 flex min-h-48 flex-col items-center justify-center gap-3 rounded-xl border border-white/[0.08] bg-[#111114] text-zinc-300"
        >
          <CalendarDays size={28} strokeWidth={1.5} />
          {result === undefined
            ? es
              ? "Cargando actividad…"
              : "Loading activity…"
            : result === null
              ? es
                ? "No se pudo consultar la actividad."
                : "Activity unavailable."
              : es
                ? "No hay actividad registrada este mes."
                : "No recorded activity this month."}
        </div>
      ) : (
        <>
          <dl className="my-4 grid grid-cols-4 divide-x divide-white/[0.08] 2xl:my-6">
            {[
              [es ? "Plata del mes" : "Monthly silver", number(silver)],
              [
                es ? "Fama del mes" : "Monthly fame",
                number(result.fame),
                partial
                  ? result.fame === null
                    ? unknown
                    : es
                      ? "Parcial"
                      : "Partial"
                  : "",
              ],
              [
                es ? "Promedio diario" : "Daily average",
                number(Math.round(silver / days.length)),
                money.toLowerCase(),
              ],
              [
                es ? "Mejor día" : "Best day",
                number(best.estimated_silver),
                dateLabel(Number(best.date_utc.slice(-2)) - 1),
              ],
            ].map(([title, value, detail], i) => (
              <div key={title} className="px-6 first:pl-1">
                <dt className="text-[13px] text-zinc-400">{title}</dt>
                <dd className="mt-1 flex flex-wrap items-baseline gap-x-2">
                  <strong
                    className={
                      "font-display text-[28px] font-semibold leading-tight 2xl:text-[36px] " +
                      (i === 0 ? "text-[#D4B475]" : "")
                    }
                  >
                    {value}
                  </strong>
                  <span className="text-xs text-zinc-400">{detail}</span>
                </dd>
              </div>
            ))}
          </dl>
          {metric === "fame" && result.fame === null ? (
            <p className="rounded-xl bg-[#111114] py-16 text-center text-zinc-300">
              {es
                ? "No hay registros de fama para este mes."
                : "No fame recorded this month."}
            </p>
          ) : (
            <div className="relative rounded-xl border border-white/[0.08] bg-[#111114] px-5 pt-6 pb-3">
              <div className="relative ml-14 h-[clamp(124px,calc(100vh-526px),490px)]">
                {[0, 1, 2, 3, 4].map((n) => (
                  <div
                    key={n}
                    className="pointer-events-none absolute w-full border-t border-white/[0.08]"
                    style={{ bottom: n * 25 + "%" }}
                  >
                    <span className="absolute right-full -translate-y-1/2 pr-3 text-[11px] text-zinc-400">
                      {formatCompactFame(Math.round((max * n) / 4))}
                    </span>
                  </div>
                ))}
                <svg
                  className="absolute inset-0 h-full w-full"
                  viewBox={`0 0 ${dates * 10} 100`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {series.map((day, i) => (
                    <rect
                      key={i}
                      x={i * 10 + 2}
                      y="0"
                      rx=".8"
                      width="6"
                      height="100"
                      className="wl-slide origin-bottom"
                      style={{
                        transform: `scaleY(${(day?.[metric] ?? 0) / max})`,
                      }}
                      fill={
                        hover === i
                          ? "#F4F4F5"
                          : metric === "fame"
                            ? "#A4B8CB"
                            : "#D4B475"
                      }
                    />
                  ))}
                </svg>
                <div
                  className="absolute inset-0 -bottom-6 flex"
                  onMouseLeave={() => setHover(null)}
                >
                  {series.map((day, i) => (
                    <button
                      type="button"
                      key={i}
                      aria-label={dateLabel(i) + " · " + number(day?.[metric])}
                      onFocus={() => setHover(i)}
                      onBlur={() => setHover(null)}
                      onMouseEnter={() => setHover(i)}
                      onClick={() => setHover(i)}
                      className="flex flex-1 items-end justify-center rounded text-xs text-zinc-400 hover:bg-white/[0.06] hover:text-white"
                    >
                      {i + 1}
                    </button>
                  ))}
                </div>
                {hover !== null && (
                  <div
                    role="tooltip"
                    className="pointer-events-none absolute bottom-1 z-10 w-52 rounded-lg border border-white/[0.16] bg-[#16161A] p-3 text-xs shadow-lg"
                    style={{
                      left: ((hover + 0.5) * 100) / dates + "%",
                      transform:
                        hover >= dates / 2
                          ? "translateX(-110%)"
                          : "translateX(10%)",
                    }}
                  >
                    <strong>{dateLabel(hover)} · UTC</strong>
                    {selected ? (
                      [
                        [money, selected.estimated_silver],
                        [fame, selected.fame],
                        [es ? "Cofres" : "Chests", selected.chests],
                        [es ? "Bolsas" : "Loot bags", selected.loot_bags],
                      ].map(([label, n]) => (
                        <div
                          key={label}
                          className="mt-1.5 flex justify-between text-zinc-400"
                        >
                          {label}
                          <span className="text-zinc-100">
                            {typeof n === "number" ? number(n) : unknown}
                          </span>
                        </div>
                      ))
                    ) : (
                      <p className="mt-1 text-zinc-400">{unknown}</p>
                    )}
                  </div>
                )}
              </div>
              <div className="h-6" />
            </div>
          )}
        </>
      )}
    </section>
  );
}
