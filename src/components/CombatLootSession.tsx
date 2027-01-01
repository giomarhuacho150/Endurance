import { memo, useId, useMemo, useRef, useState } from "react";
import {
  Backpack,
  ChevronDown,
  Castle,
  Timer,
  Gem,
  MapPin,
  PackageOpen,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { EmptyStateArt } from "./BannerArt";
import { SlidingIndicator } from "./TopNav";
import { api } from "../lib/tauri";
import { liveLootDisplay, sortSessionLoot, resourceSummary, untradableLoot } from "../lib/albionItems";
import { formatCompactSilver, formatSilver, TEXT } from "../lib/i18n";
import {
  sessionEconomy, spendingCategories,
  computeHourlyRate,
  normalizeLiveSession,
  saveLiveSession,
  formatDurationHms,
  type LiveSessionState,
} from "../lib/session";
import type { Language } from "../types/endurance";

const chests = [
  ["green", "Verde", "Green", "#22c55e"],
  ["blue", "Azul", "Blue", "#3b82f6"],
  ["purple", "Morado", "Purple", "#a855f7"],
  ["gold", "Dorado", "Gold", "#f5b82e"],
] as const;

interface SessionProps {
  session: LiveSessionState;
  elapsedMs: number;
  language: Language;
  custody?: LiveSessionState["recentPickups"];
  custodySilver?: number;
}

// Keep the scrollable list independent of the one-second clock.
const PickupRows = memo(function PickupRows({ items, language, grouped }: {
  items: LiveSessionState["recentPickups"]; language: Language; grouped: boolean;
}) {
  const [limit, setLimit] = useState(50);
  const t = TEXT[language];
  const es = language === "es";
  const number = (value: number) => formatSilver(value, language);
  const sources = es
    ? { bag: "Bolsa", chest: "Cofre", pickup: "Recogida" }
    : { bag: "Bag", chest: "Chest", pickup: "Pickup" };
  return (
    <ul className="divide-y divide-white/[0.07] px-5">
      {items.slice(0, limit).map(item => {
        const { name, icon } = liveLootDisplay(item.itemId, es ? item.nameEs : item.nameEn, es);
        const bound = untradableLoot(item.itemId);
        const rarity = chests.find(([key]) => key === item.chestRarity);
        return (
          <li key={grouped ? item.itemId : item.id}
            className="flex items-center gap-3 py-2.5 text-[13px]">
            <AlbionItemIcon itemId={icon} quality={item.quality} size={40} alt={name} hideTitle
              className="border-0! bg-transparent!" />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="truncate font-medium text-ice" title={name}>{name}</span>
                {bound && <span className="shrink-0 text-[11px] text-zinc-400">{t.nontradable}</span>}
              </div>
              {!grouped && <div className="mt-0.5 text-xs text-zinc-400">
                {item.pickedAtMs ? new Date(item.pickedAtMs).toTimeString().slice(0, 8) + " · " : ""}
                {sources[item.source]}{rarity && " · " + rarity[es ? 1 : 2]}
              </div>}
            </div>
            <span className="text-zinc-300">×{number(item.quantity)}</span>
            <strong className="font-display w-[22%] text-right text-[15px] text-ice wrap-anywhere">
              {bound ? "—" : item.estimatedSilver > 0 ? number(item.estimatedSilver) : t.officerUnknownValue}
            </strong>
          </li>
        );
      })}
      {items.length > limit && <li>
        <button type="button" className="w-full py-3 text-xs hover:bg-white/5" onClick={() => setLimit(n => n + 50)}>
          {t.lootShowMore.replace("{count}", number(items.length - limit))}
        </button>
      </li>}
    </ul>
  );
});

const SessionLoot = memo(function SessionLoot({
  recent, highlighted, language, resources, elapsedMs,
}: {
  resources: LiveSessionState["resources"];
  elapsedMs: number;
  recent: LiveSessionState["recentPickups"];
  highlighted: LiveSessionState["highlightedLoot"];
  language: Language;
}) {
  const [byValue, setByValue] = useState(false);
  const t = TEXT[language];
  const [tab, setTab] = useState<"general" | "gathering" | "fishing">("general");
  const summary = useMemo(() => tab === "general" ? null : resourceSummary(resources, tab), [resources, tab]);
  const items = useMemo(() => summary?.rows ?? sortSessionLoot(recent.length ? recent : highlighted, byValue),
    [summary, recent, highlighted, byValue]);
  const rate = summary && computeHourlyRate(summary.silver, elapsedMs);
  const es = language === "es";
  const number = (value: number) => formatSilver(value, language);
  return (
    <section
      aria-labelledby="loot-heading"
      className="session-loot relative isolate flex min-h-0 flex-col endurance-glass rounded-2xl"
    >
      <header className="relative isolate flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-3">
        <h2 id="loot-heading" className="sr-only">{t.sessionLoot}</h2>
        <div role="group" aria-labelledby="loot-heading" className="flex items-center gap-4">
          {(["general", "gathering", "fishing"] as const).map(key => (
            <button type="button" key={key} aria-pressed={tab === key}
              className="border-b border-transparent py-1.5 text-[13px] font-semibold text-zinc-400 hover:text-white aria-pressed:border-sapphire aria-pressed:text-sapphire"
              onClick={() => setTab(key)}>{t[key]}</button>
          ))}
        </div>
        {!summary && <div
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
              className="relative endurance-press endurance-sunlight-hover rounded-full px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-zinc-50 aria-pressed:text-sapphire"
            >
              {value ? t.lootHighestValue : t.lootRecent}
            </button>
          ))}
        </div>}
      </header>
      {summary && <dl className="flex shrink-0 flex-wrap gap-x-7 gap-y-1 border-t border-white/[0.08] px-5 py-3">
        {([[t.unitsLooted, summary.units], [t.sessionEstSilver, summary.silver], [t.sessionRateSilver, rate]] as const)
          .map(([label, amount]) => <div key={label} className="flex items-baseline gap-2">
            <dt className="text-xs text-zinc-400">{label}</dt>
            <dd className="font-display font-semibold text-ice">{amount === null ? "—" : number(amount)}</dd>
          </div>)}
      </dl>}
      <div key={tab + byValue} className="loot-scroll min-h-0 flex-1 overflow-auto rounded-b-2xl border-t border-white/[0.08]">
        {!!items.length && <PickupRows items={items} language={language} grouped={!!summary} />}
        {!items.length && (
          <div className="relative isolate flex min-h-full flex-col items-start justify-end overflow-hidden p-[clamp(28px,3vw,60px)]">
            <div className="absolute inset-0 -z-20 overflow-hidden opacity-70">
              <EmptyStateArt src="/assets/banners/banner-26.jpg" />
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
          </div>
        )}
      </div>
    </section>
  );
});

export const CombatLootSession = memo(function CombatLootSession({
  session,
  custody,
  custodySilver = 0,
  elapsedMs,
  language,
}: SessionProps) {
  const number = (value: number) => formatSilver(value, language);
  const t = TEXT[language];
  const { earned, spent, net } = sessionEconomy(session);
  const [expanded, setExpanded] = useState(false);
  const rate = computeHourlyRate(earned, elapsedMs);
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
  const dps = session.dps;
  const metrics = [
    {
      label: t.sessionTime,
      icon: Timer,
      value: time,
      zone: session.zoneName && session.zoneTier ? session.zoneName + " · T" + session.zoneTier : session.zoneName,
      playerFallback: session.detectedPlayerName,
    },
    {
      label: t.sessionFame,
      icon: "/assets/icons/albion/icon_module_fame.png",
      value: session.totalFame,
      detail: t.sessionRateFame,
      rate: fameRate,
    },
    {
      label: t.sessionDamage,
      icon: "/assets/icons/albion/icon_module_attack.png",
      value: session.damageDealt,
      detail: t.sessionDps,
      combat: true,
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col tabular-nums">
      <section className="endurance-glass mt-3 shrink-0 rounded-2xl px-4 py-2.5">
      <dl className="grid grid-cols-3 divide-x divide-white/[0.08]">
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
              <dt className="flex min-h-6 items-center gap-2 text-xs font-medium text-zinc-300">
                {typeof Icon === "string"
                  ? <img src={Icon} alt="" width={24} height={24} className="size-6 shrink-0 object-contain" />
                  : <Icon aria-hidden size={18} className="shrink-0 text-ice" />}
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
      <dl className="mt-2.5 grid grid-cols-3 divide-x divide-white/[0.08] border-t border-white/[0.08] pt-2.5">
        {([[t.earned, earned], [t.spent, spent], [t.netBalance, net]] as const).map(([label, amount], index) => (
          <div key={label} className="flex min-w-0 flex-wrap items-baseline gap-x-2 px-[clamp(8px,1vw,20px)] first:pl-0 last:pr-0">
            <dt className="text-xs text-zinc-300">
              {index === 1 && spent > 0 ? <button type="button" className="inline-flex items-center gap-1 hover:text-white"
                aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {label}<ChevronDown size={13} aria-hidden className={expanded ? "rotate-180" : ""} />
              </button> : label}
            </dt>
            <dd className={`font-display text-[clamp(17px,1.45vw,24px)] font-semibold ${index === 1 || amount < 0 ? "text-crimson" : "text-ice"}`}
              title={number(amount)}>{Math.abs(amount) >= 100_000_000 ? formatCompactSilver(amount, language) : number(amount)}</dd>
            {index === 0 && rate !== null && <dd className="text-xs text-zinc-400">{formatCompactSilver(rate, language)}/h</dd>}
          </div>
        ))}
      </dl>
      {spent > 0 && expanded && <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs">
        {spendingCategories.map(key => <div className="flex gap-2" key={key}>
          <dt className="text-zinc-400">{t[key]}</dt>
          <dd className={session.silverSpent[key] ? "text-crimson" : "text-zinc-500"}>{number(session.silverSpent[key])}</dd>
        </div>)}
        {(session.silverSpent.autoRespec ?? 0) > 0 && <div className="flex gap-2">
          <dt className="text-zinc-400">Auto-ReSpec</dt>
          <dd className="text-crimson">{number(session.silverSpent.autoRespec ?? 0)}</dd>
        </div>}
        {(session.marketMailSpent ?? 0) > 0 && <div className="flex gap-2">
          <dt className="text-zinc-400">{language === "es" ? "Correo de mercado" : "Market mail"}</dt>
          <dd className="text-crimson">{number(session.marketMailSpent ?? 0)}</dd>
        </div>}
      </dl>}
      </section>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(190px,19vw,268px)] items-stretch gap-4 pt-4">
        <SessionLoot
          resources={session.resources}
          elapsedMs={elapsedMs}
          recent={session.recentPickups}
          highlighted={session.highlightedLoot}
          language={language}
        />

        <aside className="endurance-glass flex max-h-full min-h-0 self-start flex-col overflow-y-auto rounded-2xl px-4 py-4 2xl:px-5 [@media(max-height:750px)]:py-2">
          {custody && custody.length > 0 && (
            <details className="mb-3 border-b border-white/10 pb-3 text-xs">
              <summary className="cursor-pointer font-semibold text-ice">
                {language === "es" ? "En custodia (Grupo)" : "In custody (Party)"} · {number(custodySilver)}
              </summary>
              <PickupRows items={custody} language={language} grouped={false} />
            </details>
          )}
          <h3 className="font-display mb-3 text-base font-semibold text-white [@media(max-height:750px)]:mb-1">{t.sessionChestDrops}</h3>
          <dl className="space-y-2 [@media(max-height:750px)]:space-y-0.5">
            {chests.map(([key, spanish, english, color]) => (
              <div key={key} className="flex items-center justify-between gap-2">
                <dt className="flex items-center gap-2.5 text-[13px] text-zinc-300">
                  <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: color }} />
                  {language === "es" ? spanish : english}
                </dt>
                <dd className="font-display text-[15px] font-semibold tabular-nums text-ice">{number(session.chests[key])}</dd>
              </div>
            ))}
          </dl>
          <dl className="mt-4 flex flex-col gap-2 border-t border-white/10 pt-4 [@media(max-height:750px)]:mt-2 [@media(max-height:750px)]:gap-1 [@media(max-height:750px)]:pt-2 [@media(max-height:750px)]:[&_dt>span]:!size-6 [@media(max-height:750px)]:[&_dt>img]:size-6">
            {counters.map(([title, n, itemId, FallbackIcon]) => (
              <div key={title} className="flex items-center justify-between gap-2"
                title={title === t.mapCounter ? t.mapCountHint : undefined}>
                <dt className="flex items-center gap-2.5 text-[13px] text-zinc-300">
                  {itemId.startsWith("/") ? (
                    <img loading="lazy" decoding="async" src={itemId} width={32} height={32} alt="" />
                  ) : (
                    <AlbionItemIcon itemId={itemId} quality={1} size={32} alt="" hideTitle
                      fallbackIcon={FallbackIcon} className="border-0! bg-transparent!" />
                  )}
                  {title}
                </dt>
                <dd className="font-display text-[15px] font-semibold tabular-nums text-ice">{number(n)}</dd>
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
        className="m-auto w-[min(420px,92vw)] endurance-glass-elevated rounded-2xl p-5 text-zinc-100 endurance-scrim"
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
