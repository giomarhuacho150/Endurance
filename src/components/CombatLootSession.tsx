import { memo, useId, useRef, useState } from "react";
import {
  Backpack,
  Castle,
  Coins,
  Star,
  Swords,
  Timer,
  Gem,
  MapPin,
  PackageOpen,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { BannerArt } from "./BannerArt";
import { SlidingIndicator } from "./TopNav";
import { perSecond } from "../lib/combatMath";
import { api } from "../lib/tauri";
import { liveLootDisplay, sessionLootType } from "../lib/albionItems";
import { formatCompactSilver, formatSilver, TEXT } from "../lib/i18n";
import {
  computeHourlyRate,
  normalizeLiveSession,
  saveLiveSession,
  formatDurationHms,
  type LiveSessionState,
} from "../lib/session";
import type { Language } from "../types/pandora";

const chests = [
  ["green", "Verde", "Green", "#80ad95"],
  ["blue", "Azul", "Blue", "#60a5fa"],
  ["purple", "Morado", "Purple", "#ae94bb"],
  ["gold", "Dorado", "Gold", "#f4f6fb"],
] as const;

interface SessionProps {
  session: LiveSessionState;
  elapsedMs: number;
  language: Language;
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
  const t = TEXT[language];
  const filters = { all: t.lootFilterAll, items: t.lootFilterItems, drops: t.lootFilterDrops };
  const [filter, setFilter] = useState<keyof typeof filters>("all");
  const loot = byValue ? highlighted : recent;
  const items = filter === "all" ? loot : loot.filter(item => sessionLootType(item.itemId) === filter);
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
          className="sr-only"
        >
          {es ? "Botín de la sesión" : "Session loot"}
        </h2>
        <div role="group" aria-labelledby="loot-heading" className="relative flex items-center">
          <SlidingIndicator active={filter} underline />
          {(Object.keys(filters) as (keyof typeof filters)[]).map(index => (
            <button type="button" key={index} aria-pressed={filter === index}
              className="pandora-press px-2.5 py-3 text-[13px] font-semibold text-zinc-300 hover:text-ice aria-pressed:text-sapphire"
              onClick={() => { setFilter(index); setLimit(50); }}>
              {filters[index]}
            </button>
          ))}
        </div>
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
              onClick={() => { setByValue(value); setLimit(50); }}
              className="relative pandora-press pandora-sunlight-hover rounded-full px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-zinc-50 aria-pressed:text-sapphire"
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
      <div key={filter + String(byValue)} className="min-h-0 flex-1 overflow-auto rounded-b-2xl border-t border-white/[0.08]">
        {!!items.length && (
          <table className="w-full min-w-[560px] table-fixed text-left text-[13px]">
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
                    className="wl-defer [contain-intrinsic-block-size:auto_60px] [&>td]:px-3 [&>td]:py-2.5"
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
                          alt={name}
                          hideTitle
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
                    <td className="font-display text-right text-[15px] font-semibold text-ice wrap-anywhere">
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
        {!items.length && (filter !== "all" || byValue) ? (
          <p role="status" className="p-6 text-center text-sm text-zinc-300">{t.lootNoMatches}</p>
        ) : !items.length && (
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
  const number = (value: number) => formatSilver(value, language);
  const t = TEXT[language];
  const bags = session.lootBags;
  const counters = [
    [t.sessionMobBags, bags.bagsOpened, "/assets/icons/albion/icon_loot_bag.png", Backpack],
    [t.homeRunes, bags.runes, "T8_RUNE", Gem],
    [t.homeSouls, bags.souls, "T8_SOUL", Gem],
    [t.homeRelics, bags.relics, "T8_RELIC", Gem],
    [t.mapCounter, session.dungeonsCompleted, "T8_RANDOM_DUNGEON_SOLO_TOKEN_1", Castle],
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
      label: t.sessionTime,
      icon: Timer,
      value: time,
      zone: session.zoneName,
      playerFallback: session.detectedPlayerName,
    },
    {
      label: t.sessionEstSilver,
      icon: Coins,
      value: session.estimatedSilver,
      detail: t.sessionRateSilver,
      rate: computeHourlyRate(session.estimatedSilver, elapsedMs),
    },
    {
      label: t.sessionFame,
      icon: Star,
      value: session.totalFame,
      detail: t.sessionRateFame,
      rate: fameRate,
    },
    {
      label: t.sessionDamage,
      icon: Swords,
      value: session.damageDealt,
      detail: t.sessionDps,
      combat: true,
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col tabular-nums">
      <dl className="pandora-glass mt-3 grid shrink-0 grid-cols-4 divide-x divide-white/[0.08] rounded-2xl px-4 py-2.5">
        {metrics.map(
          ({
            label,
            icon: Icon,
            value,
            detail,
            rate,
            combat,
            zone,
            playerFallback,
          }) => (
            <div
              key={label}
              className="min-w-0 px-[clamp(8px,1vw,20px)] first:pl-0 last:pr-0"
            >
              <dt className="flex items-center gap-2 text-xs font-medium text-zinc-300">
                <Icon aria-hidden size={18} className="shrink-0 text-ice" />
                {label}
              </dt>
              <dd className="font-display my-0.5 whitespace-nowrap text-[clamp(22px,2.1vw,36px)] leading-tight font-bold tabular-nums text-ice"
                title={typeof value === "number" ? number(value) : value}>
                {typeof value === "string" ? value : value >= 100_000_000 ? formatCompactSilver(value, language) : number(value)}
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
                  <span className="font-display text-[13px] font-medium text-ice">
                    {rate === null ? "—" : number(rate)}
                  </span>
                )}
                {combat && (
                  <>
                    <span className="font-display text-[13px] font-medium text-ice">
                      {number(dps)}
                    </span>
                    <span aria-hidden="true" className="text-zinc-400">
                      ·
                    </span>
                    <span>{t.sessionHealing}</span>
                    <span className="font-display text-[13px] font-medium text-ice">
                      {number(session.healingDone)}
                    </span>
                  </>
                )}
              </dd>
            </div>
          ),
        )}
      </dl>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(190px,19vw,268px)] items-stretch gap-4 pt-4">
        <SessionLoot
          recent={session.recentPickups}
          highlighted={session.highlightedLoot}
          language={language}
        />

        <aside className="pandora-glass max-h-full min-h-0 self-start overflow-y-auto rounded-2xl px-4 py-3 2xl:px-5">
          <h3 className="font-display mb-2 text-base font-semibold">{t.sessionChestDrops}</h3>
          <dl className="space-y-1">
            {chests.map(([key, spanish, english, color]) => (
              <div key={key} className="flex items-center justify-between gap-2">
                <dt className="flex items-center gap-2.5 text-xs text-zinc-300">
                  <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: color }} />
                  {language === "es" ? spanish : english}
                </dt>
                <dd className="font-display font-semibold">{number(session.chests[key])}</dd>
              </div>
            ))}
          </dl>
          <dl className="mt-3 space-y-1 border-t border-white/10 pt-3">
            {counters.map(([title, n, itemId, FallbackIcon]) => (
              <div key={title} className="flex items-center justify-between gap-2"
                title={title === t.mapCounter ? t.mapCountHint : undefined}>
                <dt className="flex items-center gap-2 text-xs text-zinc-300">
                  {itemId.startsWith("/") ? (
                    <img loading="lazy" decoding="async" src={itemId} width={32} height={32} alt="" />
                  ) : (
                    <AlbionItemIcon itemId={itemId} quality={1} size={32} alt="" hideTitle
                      fallbackIcon={FallbackIcon} className="border-0! bg-transparent!" />
                  )}
                  {title}
                </dt>
                <dd className="font-display font-semibold">{number(n)}</dd>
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
