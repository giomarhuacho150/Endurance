import { useEffect, useState } from "react";
import { Meter, milestone } from "./ShowcaseCards";
import { CardArt } from "./BannerArt";
import { BUILTIN_PROFILE_BANNERS } from "../lib/profileShowcase";
import {
  Backpack,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Coins,
  Flame,
  PackageOpen,
  Sparkles,
  Trophy,
} from "lucide-react";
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
  const recorded = days.filter((d) => d[metric] != null);
  const average = recorded.length
    ? Math.round((result?.[metric] ?? 0) / recorded.length)
    : null;
  const peak = recorded.reduce<(typeof days)[number] | undefined>(
    (top, d) => (!top || (d[metric] ?? 0) > (top[metric] ?? 0) ? d : top),
    undefined,
  );
  const number = (n?: number | null) =>
    n == null ? "—" : formatSilver(n, language);
  let run = 0,
    streak = 0;
  days.forEach((day, i) => {
    const previous = days[i - 1];
    run =
      previous &&
      Number(day.date_utc.slice(-2)) === Number(previous.date_utc.slice(-2)) + 1
        ? run + 1
        : 1;
    streak = Math.max(run, streak);
  });
  const compact = days.length <= 3;
  const sparse = days.length <= 5;
  const max = Math.max(1, ...days.map((d) => d[metric] ?? 0));
  const label = first
    .toLocaleDateString(locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    })
    .replace(" de ", " ");
  const dateLabel = (index: number) =>
    new Date(days[index].date_utc + "T00:00:00Z").toLocaleDateString(locale, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  const selected = hover === null ? null : days[hover];
  const unknown = es ? "Sin registro" : "Unrecorded";
  const partial = days.some((d) => d.fame === null);
  const money = es ? "Plata" : "Silver",
    fame = es ? "Fama" : "Fame";
  return (
    <section className="wl-animate-fade tabular-nums">
      <header className="flex items-center justify-between">
        <h2 className="text-xl font-semibold">
          {es ? "Resumen de tu mes" : "Your month"}
        </h2>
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
                : days.length === 1
                  ? "recorded day"
                  : "recorded days"}{" "}
              · UTC
            </span>
          )}
        </div>
      </header>
      {!result || !best ? (
        <div
          role="status"
          className="my-5 flex min-h-48 flex-col items-center justify-center gap-3 rounded-xl border border-white/[0.08] bg-surface text-zinc-300"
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
        <div
          className={`mt-4 grid gap-4 2xl:gap-6 ${compact ? "" : "grid-cols-[1.14fr_1fr]"}`}
        >
          <div
            className={`relative isolate overflow-hidden rounded-xl border border-white/[0.08] bg-surface p-5 2xl:p-8 ${
              compact
                ? "grid grid-cols-2 items-center gap-8"
                : "flex min-h-60 flex-col justify-center 2xl:min-h-80"
            }`}
          >
            <CardArt
              className="-z-10 opacity-30"
              src={BUILTIN_PROFILE_BANNERS[2]}
            />
            <div className="absolute inset-0 -z-10 bg-linear-to-t from-surface from-20% to-surface/30" />
            <div className="grid grid-cols-2 gap-6">
              {(["estimated_silver", "fame"] as const).map((m) => {
                const isMoney = m === "estimated_silver";
                const n = result[m],
                  { goal, progress } = milestone(n ?? 0);
                const Icon = isMoney ? Coins : Sparkles;
                return (
                  <div key={m}>
                    <div className="flex items-center gap-2 text-[13px] text-zinc-300">
                      <Icon size={15} />
                      {isMoney
                        ? es
                          ? "Plata del mes"
                          : "Monthly silver"
                        : es
                          ? "Fama del mes"
                          : "Monthly fame"}
                      {!isMoney &&
                        partial &&
                        n != null &&
                        (es ? " · Parcial" : " · Partial")}
                    </div>
                    <strong
                      className={
                        "font-display my-1 block text-3xl font-semibold 2xl:text-[38px] " +
                        (isMoney ? "text-[#D4B475]" : "text-white")
                      }
                    >
                      {number(n)}
                    </strong>
                    {n != null ? (
                      <>
                        <Meter
                          progress={progress}
                          tone={isMoney ? "#D4B475" : "#D4D4D8"}
                        />
                        <div className="mt-2 flex justify-between text-xs text-zinc-300">
                          <span>
                            {es ? "Próximo hito" : "Next goal"} ·{" "}
                            {formatCompactFame(goal)}
                          </span>
                          <span>{Math.floor(progress * 100)}%</span>
                        </div>
                      </>
                    ) : (
                      <span className="text-xs text-zinc-400">{unknown}</span>
                    )}
                  </div>
                );
              })}
            </div>
            <dl
              className={`grid grid-cols-[1.6fr_1.25fr_1fr_1fr] gap-3 border-white/[0.08] ${
                compact
                  ? "border-l pl-6"
                  : "mt-5 border-t pt-4 2xl:mt-8 2xl:pt-6"
              }`}
            >
              {(
                [
                  [
                    Trophy,
                    result.best_session_silver != null
                      ? es
                        ? "Mejor sesión"
                        : "Best session"
                      : es
                        ? "Mejor día"
                        : "Best day",
                    number(result.best_session_silver ?? best.estimated_silver),
                  ],
                  [
                    Flame,
                    es ? "Mejor racha" : "Best streak",
                    streak +
                      " " +
                      (es
                        ? streak === 1
                          ? "día"
                          : "días"
                        : streak === 1
                          ? "day"
                          : "days"),
                  ],
                  [
                    PackageOpen,
                    es ? "Cofres" : "Chests",
                    number(result.chests),
                  ],
                  [
                    Backpack,
                    es ? "Bolsas" : "Loot bags",
                    number(result.loot_bags) +
                      (result.loot_bags != null &&
                      days.some((d) => d.loot_bags == null)
                        ? "+"
                        : ""),
                  ],
                ] as const
              ).map(([Icon, title, n], i) => (
                <div key={title}>
                  <dt className="flex items-center gap-1.5 text-xs text-zinc-400">
                    <Icon size={14} />
                    {title}
                  </dt>
                  <dd
                    className={
                      "font-display mt-1 text-[19px] font-semibold 2xl:text-2xl " +
                      (i === 0 ? "text-[#D4B475]" : "")
                    }
                  >
                    {n}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="relative flex min-w-0 flex-col rounded-xl border border-white/[0.08] bg-surface p-5 2xl:p-8">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[17px] font-semibold">
                {es ? "Actividad diaria" : "Daily activity"}
              </h3>
              <div className="flex gap-1">
                {(["estimated_silver", "fame"] as const).map((m) => (
                  <button
                    type="button"
                    key={m}
                    aria-pressed={metric === m}
                    onClick={() => setMetric(m)}
                    className="rounded-md px-3 py-1.5 text-xs font-semibold text-zinc-400 hover:text-white aria-pressed:bg-white/10 aria-pressed:text-white"
                  >
                    {m === "fame" ? fame : money}
                  </button>
                ))}
              </div>
            </div>
            {metric === "fame" && result.fame === null ? (
              <p className="my-auto text-sm text-zinc-400">
                {es
                  ? "Sin registros de fama este mes."
                  : "No fame recorded this month."}
              </p>
            ) : (
              <div
                className={
                  "relative my-auto flex flex-1 items-stretch gap-1 py-2 " +
                  (sparse ? "flex-col justify-center" : "min-h-36")
                }
                onMouseLeave={() => setHover(null)}
              >
                {days.length === 1 && (
                  <div className="mb-1 flex items-center justify-between text-xs text-zinc-400">
                    <span className="flex items-center gap-2">
                      <CalendarDays size={14} />
                      {es ? "Primer día de actividad" : "First active day"}
                    </span>
                    <span>
                      {best.chests}{" "}
                      {es
                        ? best.chests === 1
                          ? "cofre"
                          : "cofres"
                        : best.chests === 1
                          ? "chest"
                          : "chests"}
                      {best.loot_bags != null &&
                        ` · ${best.loot_bags} ${es ? (best.loot_bags === 1 ? "bolsa" : "bolsas") : best.loot_bags === 1 ? "bag" : "bags"}`}
                    </span>
                  </div>
                )}
                {days.map((day, i) => {
                  const value = day[metric];
                  const ratio = (value ?? 0) / max;
                  const tone =
                    hover === i
                      ? "white"
                      : metric === "fame"
                        ? "#B4C3D0"
                        : "#D4B475";
                  return (
                    <button
                      type="button"
                      key={day.date_utc}
                      aria-label={dateLabel(i) + " · " + number(value)}
                      onMouseEnter={() => setHover(i)}
                      onClick={() => setHover(i)}
                      onFocus={() => setHover(i)}
                      onBlur={() => setHover(null)}
                      className={
                        "flex min-w-0 items-center rounded text-[11px] text-zinc-400 hover:bg-white/5 " +
                        (sparse
                          ? "gap-4 py-1.5 text-xs"
                          : "flex-1 flex-col justify-end gap-1.5")
                      }
                    >
                      {sparse ? (
                        <>
                          <span className="w-14 text-left">{dateLabel(i)}</span>
                          <span className="flex-1">
                            <Meter progress={ratio} tone={tone} />
                          </span>
                          <strong className="w-24 text-right font-semibold text-zinc-100">
                            {number(value)}
                          </strong>
                        </>
                      ) : (
                        <>
                          <span className="relative w-full max-w-6 flex-1 overflow-hidden rounded-sm bg-white/[0.03]">
                            <span
                              className="wl-slide absolute inset-0 origin-bottom"
                              style={{
                                background: tone,
                                transform: `scaleY(${ratio})`,
                              }}
                            />
                          </span>
                          <span>
                            {days.length < 22 || i % 2 === 0
                              ? Number(day.date_utc.slice(-2))
                              : " "}
                          </span>
                        </>
                      )}
                    </button>
                  );
                })}
                {selected && hover !== null && (
                  <div
                    role="tooltip"
                    className="wl-animate-fade pointer-events-none absolute bottom-4 z-10 w-52 rounded-lg border border-white/[0.16] bg-elevated p-3 text-xs shadow-lg"
                    style={
                      sparse
                        ? { left: "25%" }
                        : hover >= days.length / 2
                          ? {
                              right:
                                ((days.length - hover) * 100) / days.length +
                                "%",
                            }
                          : { left: ((hover + 1) * 100) / days.length + "%" }
                    }
                  >
                    <strong>{dateLabel(hover)} · UTC</strong>
                    {(
                      [
                        [money, selected.estimated_silver],
                        [fame, selected.fame],
                        [es ? "Cofres" : "Chests", selected.chests],
                        [es ? "Bolsas" : "Loot bags", selected.loot_bags],
                      ] as const
                    ).map(([title, n]) => (
                      <div
                        key={title}
                        className="mt-1.5 flex justify-between text-zinc-400"
                      >
                        {title}
                        <span className="text-zinc-100">
                          {n === null ? unknown : number(n)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="flex justify-between gap-2 border-t border-white/[0.08] pt-3 text-xs text-zinc-400">
              <span>
                {es ? "Promedio diario" : "Daily average"} · {number(average)}{" "}
                {(metric === "fame" ? fame : money).toLowerCase()}
              </span>
              <span>
                {es ? "Mejor día" : "Best day"} ·{" "}
                {peak ? dateLabel(days.indexOf(peak)) : "—"}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
