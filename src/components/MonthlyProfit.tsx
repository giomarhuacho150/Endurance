import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { CardArt } from "./BannerArt";
import { ChestIcon } from "./ChestIcon";
import { FameIcon } from "./icons/FameIcon";
import { SilverIcon } from "./icons/SilverIcon";
import { api } from "../lib/tauri";
import { formatSilver } from "../lib/i18n";
import type { AlbionServer, FarmingMonth, Language } from "../types/pandora";

const metricCard =
  "relative isolate flex min-h-[clamp(268px,29vh,380px)] min-w-0 flex-col justify-end overflow-hidden rounded-xl border border-white/[0.08] bg-surface p-5 2xl:p-6";

function MetricArtwork({ src }: { src: string }) {
  return (
    <>
      <CardArt src={src} className="-z-20" />
      <span
        aria-hidden
        className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,rgba(22,27,38,0.10),rgba(22,27,38,0.20)_25%,rgba(22,27,38,0.82)_43%,#161B26)]"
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
  const today = new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState(today);
  const [result, setResult] = useState<FarmingMonth | null>();
  const [historical, setHistorical] = useState<number | null>();
  const first = new Date(month + "-01T00:00:00Z");
  const shift = (offset: number) => {
    const date = new Date(first);
    date.setUTCMonth(date.getUTCMonth() + offset);
    setResult(undefined);
    setMonth(date.toISOString().slice(0, 7));
  };

  useEffect(() => {
    let active = true;
    const load = () => {
      void api.getFarmingSummary(server, player, "total").then(
        (data) => {
          if (active) setHistorical(data.estimated_silver);
        },
        () => {
          if (active) setHistorical((prev) => prev ?? null);
        },
      );
      void api.getFarmingMonth(server, player, month).then(
        (data) => {
          if (active) setResult(data);
        },
        () => {
          if (active) setResult((prev) => prev ?? null);
        },
      );
    };
    load();
    const timer = month === today ? setInterval(load, 30000) : undefined;
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [month, today, server, player]);

  const days = result?.days ?? [];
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
      <span className="text-sm font-medium tracking-normal text-zinc-400">
        {value === undefined ? pending : unavailable}
      </span>
    ) : formatSilver(value, language);
  const categories = [
    {
      field: "fame",
      label: es ? "Fama PvM" : "PvM fame",
      art: <FameIcon className="size-20 drop-shadow-lg" />,
      background: "/assets/banners/banner-04.jpg",
    },
    {
      field: "chests",
      label: es ? "Cofres" : "Chests",
      art: <ChestIcon rarity="gold" size={86} framed={false} alt="" />,
      background: "/assets/banners/banner-02.jpg",
    },
    {
      field: "loot_bags",
      label: es ? "Botín" : "Loot",
      art: <ChestIcon rarity="purple" size={86} framed={false} alt="" />,
      background: "/assets/banners/banner-17.jpg",
    },
  ] as const;

  return (
    <section className="wl-animate-fade space-y-4 tabular-nums">
      <header className="flex items-center justify-between gap-5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="wl-btn-secondary rounded-md p-1.5"
            aria-label={es ? "Mes anterior" : "Previous month"}
            onClick={() => shift(-1)}
          >
            <ChevronLeft size={17} />
          </button>
          <h2 className="font-display w-36 text-center text-base font-semibold tracking-[-0.02em] capitalize xl:w-40 xl:text-lg">
            {monthLabel}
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
        </div>
        <span className="text-xs text-zinc-400">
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

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-[1.4fr_repeat(3,minmax(0,1fr))] 2xl:gap-5">
        <div className={metricCard}>
          <MetricArtwork src="/assets/banners/banner-09.jpg" />
          <dt className="flex items-center gap-2 text-base font-semibold text-zinc-100">
            <SilverIcon className="size-8 drop-shadow-md" />
            {es ? "Plata" : "Silver"} · {period}
          </dt>
          <dd className="font-display mt-2 text-3xl font-semibold leading-none tracking-[-0.02em] text-[#D4B475] xl:text-4xl 2xl:text-[42px]">
            {readout(result && result.estimated_silver)}
          </dd>
          <dt className="mt-4 text-xs text-zinc-300">
            {es ? "Total histórico" : "All time"}
          </dt>
          <dd className="font-display mt-1 text-xl font-semibold leading-none tracking-[-0.02em] text-white">
            {readout(historical)}
          </dd>
        </div>
        {categories.map(({ field, label, art, background }) => (
          <div key={field} className={metricCard}>
            <MetricArtwork src={background} />
            <dt className="flex flex-col gap-3 text-base font-semibold text-zinc-100">
              <span aria-hidden className="flex h-[86px] items-center pl-1">
                {art}
              </span>
              {label}
            </dt>
            <dd
              className="font-display mt-2 text-2xl font-semibold leading-none tracking-[-0.02em] text-white xl:text-3xl 2xl:text-4xl"
              title={days.some((day) => day[field] == null)
                ? (es ? "Solo se suman los registros disponibles" : "Recorded values only")
                : undefined}
            >
              {readout(result && (result[field] ?? 0))}
              {field === "loot_bags" && result && (
                <span className="ml-2 text-xs font-medium tracking-normal text-zinc-400">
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
