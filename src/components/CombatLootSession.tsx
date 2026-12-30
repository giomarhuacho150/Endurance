import { memo, useId, useRef, useState } from "react";
import {
  Backpack,
  Castle,
  Gem,
  MapPin,
  PackageOpen,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { BannerArt } from "./BannerArt";
import { SlidingIndicator } from "./TopNav";
import { ChestIcon } from "./ChestIcon";
import { perSecond } from "../lib/combatMath";
import { api } from "../lib/tauri";
import { liveLootDisplay } from "../lib/albionItems";
import { formatCompactFame, formatSilver, TEXT } from "../lib/i18n";
import {
  computeHourlyRate,
  normalizeLiveSession,
  saveLiveSession,
  sessionPace,
  formatDurationHms,
  type LiveSessionState,
} from "../lib/session";
import type { Language } from "../types/pandora";

const chests = [
  ["green", "Verde", "Green"],
  ["blue", "Azul", "Blue"],
  ["purple", "Morado", "Purple"],
  ["gold", "Dorado", "Gold"],
] as const;

interface SessionProps {
  session: LiveSessionState;
  elapsedMs: number;
  language: Language;
}

// Both lines share the same scale. Only observed session rates enter the series.
function Pace({ session, elapsedMs, language }: SessionProps) {
  const es = language === "es";
  const history = sessionPace(session, elapsedMs);
  const silver = computeHourlyRate(session.estimatedSilver, elapsedMs);
  const fame = computeHourlyRate(session.totalFame, elapsedMs);
  const max = Math.max(1, ...history.flatMap((p) => [p.silver, p.fame]));
  return (
    <section className="flex items-center gap-6 pandora-glass rounded-2xl px-4 py-3 2xl:px-6 2xl:py-5">
      <dl className="min-w-[136px] space-y-2 text-xs">
        {(["silver", "fame"] as const).map((metric, i) => {
          const value = i ? fame : silver;
          return (
            <div
              key={metric}
              className="flex items-center justify-between gap-3"
            >
              <dt className="flex items-center gap-2 text-zinc-300">
                <span
                  className={
                    "h-0.5 w-3 rounded " +
                    (i ? "bg-[#BBADDB]" : "bg-zinc-100")
                  }
                />
                {i ? TEXT[language].sessionRateFame : TEXT[language].sessionRateSilver}
              </dt>
              <dd
                className="font-display text-sm font-semibold"
                title={
                  value === null ? undefined : formatSilver(value, language)
                }
              >
                {value === null ? "—" : formatCompactFame(value)}
              </dd>
            </div>
          );
        })}
      </dl>
      <div className="relative min-w-0 flex-1">
        <svg
          viewBox="0 0 300 60"
          preserveAspectRatio="none"
          className="h-12 w-full 2xl:h-20"
          aria-hidden="true"
        >
          <path
            d="M0 5H300 M0 30H300 M0 55H300"
            stroke="white"
            opacity=".09"
            strokeDasharray="3 4"
          />
          {(["silver", "fame"] as const).map((metric, i) => (
            <polyline
              key={metric}
              points={history
                .map(
                  (p, j) =>
                    `${(j * 300) / Math.max(1, history.length - 1)},${55 - (50 * p[metric]) / max}`,
                )
                .join(" ")}
              fill="none"
              stroke={i ? "#BBADDB" : "#F4F4F5"}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
            />
          ))}
        </svg>
        {history.length < 2 && (
          <span className="absolute inset-0 flex items-center justify-center text-xs text-zinc-400">
            {es ? "Esperando muestras" : "Waiting for samples"}
          </span>
        )}
      </div>
    </section>
  );
}

// Keep sorting and the scrollable table independent of the one-second clock.
const SessionLoot = memo(function SessionLoot({
  recent, highlighted, language,
}: {
  recent: LiveSessionState["recentPickups"];
  highlighted: LiveSessionState["highlightedLoot"];
  language: Language;
}) {
  const [byValue, setByValue] = useState(false);
  const [limit, setLimit] = useState(50);
  const items = byValue ? highlighted : recent;
  const es = language === "es";
  const number = (value: number) => formatSilver(value, language);
  const sources = es
    ? { bag: "Bolsa", chest: "Cofre", pickup: "Recogida" }
    : { bag: "Bag", chest: "Chest", pickup: "Pickup" };
  return (
    <section
      aria-labelledby="loot-heading"
      className="session-loot relative isolate flex min-h-0 flex-col pandora-glass rounded-2xl"
    >
      <header className="relative isolate flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-3">
        <h2
          id="loot-heading"
          className="font-display text-lg font-semibold tracking-tight"
        >
          {es ? "Botín de la sesión" : "Session loot"}
        </h2>
        <div
          role="group"
          aria-labelledby="loot-heading"
          className="relative isolate flex gap-1 rounded-full bg-white/[0.05] p-1"
        >
          <SlidingIndicator active={byValue ? "value" : "recent"} />
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              aria-pressed={byValue === value}
              onClick={() => setByValue(value)}
              className="relative pandora-press pandora-sunlight-hover rounded-full px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-zinc-50 aria-pressed:text-zinc-50"
            >
              {value
                ? es
                  ? "Mayor valor"
                  : "Highest value"
                : es
                  ? "Reciente"
                  : "Recent"}
            </button>
          ))}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto rounded-b-2xl border-t border-white/[0.08]">
        {!!items.length && (
          <table className="w-full min-w-[640px] table-fixed text-left text-[13px]">
            <thead className="sticky top-0 z-10 bg-[rgba(24,29,41,0.94)] text-xs text-slate-300">
              <tr className="[&>th]:px-3 [&>th]:py-2.5 [&>th]:font-medium">
                <th className="w-24">{es ? "Hora" : "Time"}</th>
                <th>{es ? "Objeto" : "Item"}</th>
                <th className="w-[14%] text-right">
                  {es ? "Cantidad" : "Quantity"}
                </th>
                <th className="w-[18%]">{es ? "Origen" : "Source"}</th>
                <th className="w-[20%] text-right">
                  {es ? "Valor en plata" : "Silver value"}
                </th>
              </tr>
            </thead>
            <tbody className="pandora-rows divide-y divide-white/[0.08]">
              {items.slice(0, limit).map((item) => {
                const { icon, name } = liveLootDisplay(item.itemId, es ? item.nameEs : item.nameEn, es);
                const rarity = chests.find(
                  ([key]) => key === item.chestRarity,
                );
                return (
                  <tr
                    key={item.id}
                    className="[&>td]:px-3 [&>td]:py-2.5"
                  >
                    <td className="font-display text-zinc-400">
                      {item.pickedAtMs
                        ? new Date(item.pickedAtMs)
                            .toTimeString()
                            .slice(0, 8)
                        : "—"}
                    </td>
                    <td>
                      <div className="flex items-center gap-3">
                        <AlbionItemIcon
                          itemId={icon}
                          quality={item.quality}
                          size={40}
                          alt=""
                        />
                        <span
                          className="truncate font-medium text-zinc-100"
                          title={name}
                        >
                          {name}
                        </span>
                      </div>
                    </td>
                    <td className="font-display text-right text-sm text-zinc-200">
                      {number(item.quantity)}
                    </td>
                    <td className="text-zinc-400">
                      {sources[item.source]}
                      {rarity && ` · ${rarity[es ? 1 : 2]}`}
                    </td>
                    <td className="font-display text-right text-[15px] font-semibold text-zinc-50 wrap-anywhere">
                      {item.estimatedSilver > 0
                        ? number(item.estimatedSilver)
                        : "—"}
                    </td>
                  </tr>
                );
              })}
              {items.length > limit && (
                <tr><td colSpan={5} className="text-center">
                  <button type="button" className="w-full py-3 text-xs hover:bg-white/5"
                    onClick={() => setLimit(n => n + 50)}>
                    {TEXT[language].lootShowMore.replace("{count}", number(items.length - limit))}
                  </button>
                </td></tr>
              )}
            </tbody>
          </table>
        )}
        {!items.length && (
          <div className="relative isolate flex min-h-full flex-col items-start justify-end overflow-hidden p-[clamp(28px,3vw,60px)]">
            <div className="absolute inset-0 -z-20 opacity-70">
              <BannerArt src="/assets/banners/banner-26.jpg" />
            </div>
            <div className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_55%_30%,transparent,rgba(14,17,24,0.22)_80%),linear-gradient(180deg,rgba(14,17,24,0.18),transparent_25%,rgba(14,17,24,0.56)_93%)]" />
            <PackageOpen
              className="mb-4 text-zinc-300"
              size={32}
              strokeWidth={1.5}
            />
            <h3 className="text-[clamp(26px,2.1vw,38px)] font-semibold tracking-tight">
              {es ? "Aún no hay botín" : "No loot yet"}
            </h3>
            <p className="mt-2 text-[13px] text-zinc-300 2xl:text-[15px]">
              {es
                ? "Los objetos aparecerán aquí cuando los recojas en Albion."
                : "Items will appear here as you pick them up in Albion."}
            </p>
          </div>
        )}
      </div>
    </section>
  );
});

export const CombatLootSession = memo(function CombatLootSession({
  session,
  elapsedMs,
  language,
}: SessionProps) {
  const es = language === "es";
  const number = (value: number) => formatSilver(value, language);
  const t = TEXT[language];
  const bags = session.lootBags;
  const topDrops = session.highlightedLoot.slice(0, 3).map((item) => ({
    ...item,
    ...liveLootDisplay(item.itemId, es ? item.nameEs : item.nameEn, es),
  }));
  const counters = [
    {
      values: [
        [t.sessionMobBags, bags.bagsOpened, "/assets/icons/albion/icon_loot_bag.png", Backpack],
      ],
    },
    {
      values: [
        [es ? "Runas" : "Runes", bags.runes, "T4_RUNE", Gem],
        [es ? "Almas" : "Souls", bags.souls, "T4_SOUL", Gem],
        [es ? "Reliquias" : "Relics", bags.relics, "T4_RELIC", Gem],
      ],
    },
    {
      values: [
        [
          es ? "Mazmorras" : "Dungeons",
          session.dungeonsCompleted,
          "T6_RANDOM_DUNGEON_SOLO_TOKEN_1",
          Castle,
        ],
      ],
    },
  ] as const;
  const time = formatDurationHms(elapsedMs);
  // Keep the rates moving between Photon snapshots, including the first minute boundary.
  const fameRate =
    elapsedMs === session.elapsedMs && session.famePerHour !== null
      ? session.famePerHour
      : computeHourlyRate(session.totalFame, elapsedMs);
  const dps =
    elapsedMs === session.elapsedMs
      ? session.dps
      : perSecond(session.damageDealt, elapsedMs);
  const metrics = [
    {
      label: es ? "Tiempo" : "Time",
      value: time,
      zone: session.zoneName,
      playerFallback: session.detectedPlayerName,
    },
    {
      label: t.sessionEstSilver,
      icon: "/assets/icons/albion/icon_module_silver.png",
      currency: true,
      value: number(session.estimatedSilver),
      detail: t.sessionRateSilver,
      rate: computeHourlyRate(session.estimatedSilver, elapsedMs),
    },
    {
      label: t.sessionFame,
      icon: "/assets/icons/albion/icon_module_fame.png",
      value: number(session.totalFame),
      detail: t.sessionRateFame,
      rate: fameRate,
    },
    {
      label: es ? "Daño" : "Damage",
      value: number(session.damageDealt),
      detail: "DPS",
      combat: true,
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col tabular-nums">
      <dl className="pandora-glass mt-4 grid shrink-0 grid-cols-2 gap-y-4 divide-white/[0.08] rounded-2xl px-5 py-3 md:grid-cols-[0.88fr_1.08fr_0.96fr_1.22fr] md:divide-x 2xl:py-5">
        {metrics.map(
          ({
            label,
            icon,
            value,
            detail,
            rate,
            combat,
            currency,
            zone,
            playerFallback,
          }) => (
            <div
              key={label}
              className="min-w-0 px-4 first:pl-1 last:pr-0 xl:px-7"
            >
              <dt className="flex h-6 items-center gap-2 text-[11px] font-semibold tracking-[0.12em] text-zinc-300 uppercase">
                {icon && <img src={icon} width={24} height={24} alt="" className="shrink-0 object-contain" />}
                {label}
              </dt>
              <dd
                className={`font-display my-2 wrap-anywhere tabular-nums leading-tight ${currency ? "text-3xl font-bold text-zinc-50 xl:text-4xl" : "text-2xl font-semibold text-zinc-100 xl:text-3xl"}`}
              >
                {value}
              </dd>
              <dd className="flex min-h-5 flex-wrap items-baseline gap-x-1.5 text-xs text-zinc-400">
                {zone ? (
                  <span
                    className="inline-flex min-w-0 max-w-full items-center gap-1 text-zinc-400"
                    title={zone}
                  >
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <span className="truncate">{zone}</span>
                  </span>
                ) : playerFallback ? (
                  <span className="truncate text-zinc-400">
                    {playerFallback}
                  </span>
                ) : (
                  detail
                )}
                {rate !== undefined && (
                  <span className="font-display text-[13px] font-medium text-zinc-200">
                    {rate === null ? "—" : number(rate)}
                  </span>
                )}
                {combat && (
                  <>
                    <span className="font-display text-[13px] font-medium text-zinc-200">
                      {number(dps)}
                    </span>
                    <span aria-hidden="true" className="text-zinc-400">
                      ·
                    </span>
                    <span>{es ? "Curación" : "Healing"}</span>
                    <span className="font-display text-[13px] font-medium text-zinc-200">
                      {number(session.healingDone)}
                    </span>
                  </>
                )}
              </dd>
            </div>
          ),
        )}
      </dl>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-5 pt-4 2xl:gap-6 2xl:pt-6">
        <SessionLoot
          recent={session.recentPickups}
          highlighted={session.highlightedLoot}
          language={language}
        />

        <aside className="flex min-h-0 flex-col gap-3 overflow-y-auto 2xl:gap-5 [&>section]:shrink-0">
          <Pace
            key={session.startedAt}
            session={session}
            elapsedMs={elapsedMs}
            language={language}
          />
          <section className="flex flex-col pandora-glass rounded-2xl px-4 py-3 2xl:px-6 2xl:py-5">
            <h3 className="font-display mb-1 text-base font-semibold tracking-tight 2xl:text-lg">
              {es ? "Los 3 objetos más valiosos" : "Top 3 drops"}
            </h3>
            {topDrops.length ? (
              <ol className="flex flex-1 flex-col divide-y divide-white/[0.08]">
                {topDrops.map((item, i) => (
                  <li
                    className="pandora-sunlight-hover relative flex min-h-14 items-center gap-3 rounded-lg px-1 py-2 text-[13px] 2xl:py-3 2xl:text-sm"
                    key={item.id}
                  >
                    <span className={i ? "text-zinc-400" : "text-zinc-100"}>
                      {i + 1}
                    </span>
                    <AlbionItemIcon
                      itemId={item.icon}
                      quality={item.quality}
                      size={40}
                      alt=""
                    />
                    <span className="truncate" title={item.name}>
                      {item.name}
                    </span>
                    <span className="text-zinc-400">×{item.quantity}</span>
                    <strong className="font-display ml-auto shrink-0 text-sm font-semibold text-zinc-50">
                      {number(item.estimatedSilver)}
                    </strong>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="flex min-h-[clamp(72px,10vh,120px)] items-center justify-center gap-3 text-[13px] text-zinc-400">
                <Gem size={24} strokeWidth={1.4} />
                {es ? "Sin objetos valorados todavía" : "No valued drops yet"}
              </div>
            )}
          </section>
          <section className="pandora-glass rounded-2xl px-4 py-3 2xl:px-6 2xl:py-5">
            <h3 className="font-display mb-2 text-base font-semibold 2xl:mb-4 2xl:text-lg">
              {es ? "Cofres abiertos" : "Chests opened"}
            </h3>
            <dl className="grid grid-cols-2 gap-y-3 xl:grid-cols-4 xl:divide-x xl:divide-white/[0.08]">
              {chests.map(([key, spanish, english]) => (
                <div
                  key={key}
                  className="flex flex-wrap items-center justify-center gap-1.5 2xl:gap-3"
                >
                  <ChestIcon
                    rarity={key}
                    size={34}
                    framed={false}
                    alt=""
                    className="!filter-none 2xl:!size-11"
                  />
                  <div>
                    <dt className="text-xs text-zinc-400">
                      {es ? spanish : english}
                    </dt>
                    <dd className="font-display text-base font-semibold">
                      {number(session.chests[key])}
                    </dd>
                  </div>
                </div>
              ))}
            </dl>
          </section>
          <dl className="pandora-glass grid grid-cols-[1fr_2.7fr_1.2fr] divide-x divide-white/[0.08] rounded-2xl text-center text-xs text-zinc-400">
            {counters.map(({ values }) => (
              <div
                key={values[0][0]}
                className="flex flex-wrap items-center justify-evenly gap-2 px-1.5 py-3 2xl:py-4.5"
              >
                {values.map(([title, n, itemId, FallbackIcon]) => (
                  <div
                    key={title}
                    className="flex flex-col items-center gap-1"
                  >
                    {itemId.startsWith("/") ? (
                      <img loading="lazy" decoding="async" src={itemId} width={32} height={32} alt="" className="object-contain 2xl:size-10" />
                    ) : <AlbionItemIcon
                      itemId={itemId}
                      quality={1}
                      size={32}
                      alt={title}
                      hideTitle
                      fallbackIcon={FallbackIcon}
                      className="border-0! bg-transparent! 2xl:!size-10"
                    />}
                    <dt className="text-[11.5px] text-zinc-300">{title}</dt>
                    <dd className="font-display text-base leading-none font-semibold text-zinc-100 2xl:text-xl">
                      {number(n)}
                    </dd>
                  </div>
                ))}
              </div>
            ))}
          </dl>
        </aside>
      </div>
    </div>
  );
});

type SessionSnapshot = Awaited<ReturnType<typeof api.resetLiveSession>>;

export function EndSessionButton({
  session,
  elapsedMs,
  language,
  disabled,
  clearAudit,
  onEnded,
  onNotify,
}: {
  session?: LiveSessionState;
  elapsedMs?: number;
  language: Language;
  disabled?: boolean;
  clearAudit?: boolean;
  onEnded: (snapshot: SessionSnapshot) => void;
  onNotify: (message: string) => void;
}) {
  const es = language === "es";
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [snapshot, setSnapshot] = useState<LiveSessionState | null>(null);
  const [busy, setBusy] = useState(false);
  const summary = session ?? snapshot;
  const label = es ? "Terminar sesión" : "End session";

  async function openConfirmation() {
    if (!session) {
      setBusy(true);
      try {
        setSnapshot(normalizeLiveSession(await api.getLiveSessionState()));
      } catch {
        onNotify(
          es ? "No se pudo leer la sesión." : "Could not load the session.",
        );
        return;
      } finally {
        setBusy(false);
      }
    }
    dialog.current?.showModal();
  }

  async function confirm() {
    if (busy || !summary) return;
    setBusy(true);
    try {
      const result = await api.resetLiveSession();
      saveLiveSession(normalizeLiveSession(result.session));
      onEnded(result);
      dialog.current?.close();
      onNotify(es ? "Sesión terminada." : "Session ended.");
    } catch {
      dialog.current?.close();
      onNotify(
        es ? "No se pudo terminar la sesión." : "Could not end the session.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => void openConfirmation()}
        className="wl-btn-secondary rounded-md px-3 py-1.5 text-[12px]"
      >
        {label}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        className="m-auto w-[min(420px,92vw)] pandora-glass-elevated rounded-2xl p-5 text-zinc-100 pandora-scrim"
      >
        <h2 id={titleId} className="text-lg font-semibold tracking-tight">
          {es ? "¿Terminar sesión?" : "End session?"}
        </h2>
        <p className="mt-2 text-[13px] text-zinc-400">
          {TEXT[language].sessionResetNote}
          {clearAudit &&
            (es
              ? " También se borrarán los datos del cofre y las notas."
              : " Chest data and notes will also be cleared.")}
        </p>
        {summary && (
          <dl className="my-4 divide-y divide-white/[0.08] text-[13px] tabular-nums">
            {[
              [
                es ? "Duración" : "Elapsed time",
                formatDurationHms(elapsedMs ?? summary.elapsedMs),
              ],
              [
                es ? "Plata estimada" : "Estimated silver",
                formatSilver(summary.estimatedSilver, language),
              ],
              [es ? "Fama" : "Fame", formatSilver(summary.totalFame, language)],
            ].map(([name, value]) => (
              <div key={name} className="flex justify-between gap-4 py-2">
                <dt className="text-zinc-400">{name}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="flex justify-end gap-2 text-[13px]">
          <button
            type="button"
            disabled={busy}
            onClick={() => dialog.current?.close()}
            className="wl-btn-secondary rounded-md px-3 py-2"
          >
            {es ? "Cancelar" : "Cancel"}
          </button>
          <button
            type="button"
            disabled={busy || !summary}
            onClick={() => void confirm()}
            className="wl-btn-primary rounded-md px-3 py-2"
          >
            {label}
          </button>
        </div>
      </dialog>
    </>
  );
}
