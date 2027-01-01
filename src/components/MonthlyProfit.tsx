import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { CardArt } from "./BannerArt";
import { personalProfit, shiftMonth, utcMonth } from "../lib/farmingMonth";
import { profitRevision, readProfitDays, subscribeProfit } from "../lib/lootCapture";
import { api } from "../lib/tauri";
import { formatSilver, TEXT } from "../lib/i18n";
import type { AlbionServer, FarmingMonth, Language } from "../types/endurance";

const monthlyGlass =
  "endurance-glass endurance-sunlight-hover relative rounded-2xl tabular-nums";

const monthButton =
  "endurance-press endurance-sunlight-hover relative grid size-9 place-items-center rounded-xl text-slate-200 enabled:hover:text-ice disabled:opacity-35";

const metricCard =
  `${monthlyGlass} show-card isolate flex min-h-[clamp(300px,34vh,420px)] min-w-0 flex-col justify-end overflow-hidden p-6 2xl:p-7`;

function MetricArtwork({ src }: { src: string }) {
  return (
    <>
      <CardArt src={src} className="show-art -z-20 opacity-80" />
      <span
        aria-hidden
        className="absolute inset-0 -z-10 rounded-[inherit] bg-linear-to-t from-[#0b101b]/82 via-[#0e1524]/32 via-48% to-transparent"
      />
    </>
  );
}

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
  const [today, setToday] = useState(() => utcMonth());
  // A null selection follows UTC month changes, including while the PC sleeps.
  const [selected, select] = useState<string | null>(null);
  const month = selected ?? today;
  const [loaded, setLoaded] = useState<{ month: string; data: FarmingMonth | null }>();
  const result = loaded?.month === month ? loaded.data : undefined;
  const revision = useSyncExternalStore(subscribeProfit, profitRevision);
  const adjustments = useMemo(() => readProfitDays(server, player), [server, player, revision]);
  const [historical, setHistorical] = useState<number | null>();
  const first = new Date(month + "-01T00:00:00Z");
  const shift = (offset: number) => {
    const next = shiftMonth(month, offset);
    select(next >= today ? null : next);
  };

  useEffect(() => {
    let active = true;
    let generation = 0;
    const load = () => {
      const current = utcMonth();
      if (current !== today) {
        setToday(current);
        return;
      }
      const request = ++generation;
      void api.getFarmingSummary(server, player, "total").then(
        (data) => {
          if (active && request === generation) setHistorical(data.estimated_silver);
        },
        () => {
          if (active && request === generation) setHistorical((prev) => prev ?? null);
        },
      );
      void api.getFarmingMonth(server, player, month).then(
        (data) => {
          if (active && request === generation) setLoaded({ month, data });
        },
        () => {
          if (active && request === generation) setLoaded((prev) => prev?.month === month ? prev : { month, data: null });
        },
      );
    };
    load();
    const refresh = () => month === today ? load() : setToday(utcMonth());
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
      clearInterval(timer);
    };
  }, [month, today, server, player, revision]);

  const days = result?.days ?? [];
  const profit = personalProfit((result?.estimated_silver ?? 0) + (result?.market_mail_net ?? 0), adjustments, month);
  const allTime = personalProfit((historical ?? 0) + (result?.market_mail_net_total ?? 0), adjustments);

  const monthLabel = first.toLocaleDateString(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).replace(" de ", " ");
  const period = month === today
    ? (es ? "Este mes" : "This month")
    : (es ? "Mes seleccionado" : "Selected month");
  const pending = es ? "Cargando…" : "Loading…";
  const unavailable = es ? "Sin datos" : "Unavailable";
  const readout = (value: number | null | undefined) =>
    value == null ? (
      <span className="text-sm font-medium tracking-normal text-slate-200">
        {value === undefined ? pending : unavailable}
      </span>
    ) : formatSilver(value, language);
  const categories = [
    {
      field: "fame",
      label: TEXT[language].homePveFame,
      background: "/assets/banners/banner-04.jpg",
    },
    {
      field: "chests",
      label: es ? "Cofres" : "Chests",
      background: "/assets/banners/banner-02.jpg",
    },
    {
      field: "loot_bags",
      label: es ? "Botín" : "Loot",
      background: "/assets/banners/banner-17.jpg",
    },
  ] as const;

  return (
    <section className="space-y-5 tabular-nums">
      <header className="flex items-center justify-between gap-5">
        <div className={`${monthlyGlass} ${month !== today ? "endurance-sunlight-active text-ice" : ""} flex items-center gap-1 p-1`}>
          <button
            type="button"
            className={monthButton}
            aria-label={es ? "Mes anterior" : "Previous month"}
            onClick={() => shift(-1)}
          >
            <ChevronLeft size={17} />
          </button>
          <h2 key={month} className="endurance-swap font-display w-36 text-center text-base font-semibold tracking-[-0.02em] capitalize xl:w-40 xl:text-lg">
            {monthLabel}
          </h2>
          <button
            type="button"
            className={monthButton}
            aria-label={es ? "Mes siguiente" : "Next month"}
            disabled={month >= today}
            onClick={() => shift(1)}
          >
            <ChevronRight size={17} />
          </button>
        </div>
        <span className="text-xs text-slate-200">
          {days.length > 0 && (
            <>
              {days.length}{" "}
              {es
                ? (days.length === 1 ? "día registrado" : "días registrados")
                : (days.length === 1 ? "recorded day" : "recorded days")} ·{" "}
            </>
          )}
          UTC
        </span>
      </header>

      <dl className="grid grid-cols-2 gap-4 lg:grid-cols-[1.4fr_repeat(3,minmax(0,1fr))] 2xl:gap-5">
        <div className={metricCard}>
          <MetricArtwork src="/assets/banners/banner-09.jpg" />
          <dt className="mt-4 text-base font-semibold text-zinc-100 xl:text-lg">
            {es ? "Neto personal" : "Personal net"} · {period}
          </dt>
          <dd className="font-display mt-2 text-4xl font-bold leading-none tracking-[-0.02em] text-white xl:text-[44px] 2xl:text-5xl">
            {readout(result && profit.net)}
          </dd>
          <dt className="mt-4 border-t border-white/[0.10] pt-3.5 text-xs font-medium text-zinc-300">
            {es ? "Total histórico" : "All time"}
          </dt>
          <dd className="font-display mt-1 text-xl font-bold leading-none tracking-[-0.02em] text-white xl:text-2xl">
            {readout(historical == null ? historical : allTime.net)}
          </dd>
          {profit.custody > 0 && <>
            <dt className="mt-3 text-xs font-medium text-zinc-300">
              {es ? "En custodia (Grupo)" : "In custody (Party)"}
            </dt>
            <dd className="font-display text-lg font-semibold text-ice">{readout(profit.custody)}</dd>
          </>}
        </div>
        {categories.map(({ field, label, background }) => (
          <div key={field} className={metricCard}>
            <MetricArtwork src={background} />
            <dt className="mt-4 text-base font-semibold text-zinc-100 xl:text-lg">
              {label}
            </dt>
            <dd
              className="font-display mt-2 text-3xl font-bold leading-none tracking-[-0.02em] text-white xl:text-4xl 2xl:text-[44px]"
              title={days.some((day) => day[field] == null)
                ? (es ? "Solo se suman los registros disponibles" : "Recorded values only")
                : undefined}
            >
              {readout(result && (result[field] ?? 0))}
              {field === "loot_bags" && result && (
                <span className="ml-2 text-xs font-medium tracking-normal text-slate-200">
                  {es
                    ? (result.loot_bags === 1 ? "bolsa" : "bolsas")
                    : (result.loot_bags === 1 ? "bag" : "bags")}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
