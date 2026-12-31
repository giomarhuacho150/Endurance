import { LootList } from "./LootList";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Minus, Plus } from "lucide-react";
import { liveLootDisplay } from "../lib/albionItems";
import { formatCompactSilver, formatSilver, TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import { createCtaSample } from "../lib/zvzExample";
import { summarizeLoot, type OfficerRow } from "../lib/zvz";
import type { Language, ZvzControls, ZvzSnapshot } from "../types/pandora";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { BannerArt } from "./BannerArt";

type Mode = "castles" | "zvz";
type Controls = Omit<ZvzControls, "session_id">;

function useOfficerLedger(active: boolean) {
  const [snapshot, setSnapshot] = useState<ZvzSnapshot>();
  const current = useRef<ZvzSnapshot | undefined>(undefined);
  const generation = useRef(0);
  const changing = useRef(false);
  const [pending, setPending] = useState(false);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (!active) return;
    let reading = false;
    let disposed = false;
    async function read() {
      if (reading || changing.current || document.hidden) return;
      const token = generation.current;
      reading = true;
      try {
        const last = current.current;
        const result = await api.getZvzState(last?.session_id ?? null, last?.revision ?? null);
        if (disposed || generation.current !== token) return;
        setOffline(false);
        if (result && (result.session_id !== last?.session_id || result.revision !== last.revision)) {
          current.current = result;
          setSnapshot(result);
        }
      } catch {
        if (!disposed && generation.current === token) setOffline(true);
      } finally {
        reading = false;
      }
    }
    void read();
    const timer = setInterval(read, 1000);
    document.addEventListener("visibilitychange", read);
    return () => {
      disposed = true;
      ++generation.current;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [active]);

  useEffect(() => {
    if (!active || !snapshot?.session_id) return;
    const sync = () => void api.syncZvzRoster().catch(() => {
      // Capture continues with verified live affiliations and the local cache.
    });
    sync();
    const timer = setInterval(sync, 5 * 60_000);
    return () => clearInterval(timer);
  }, [active, snapshot?.session_id, snapshot?.guild_name]);

  // Read once more when opening the studio so the final burst of loot is
  // included. Never open a former character's ledger after an async reset.
  async function request(controls?: Controls) {
    if (!active || !snapshot || changing.current) return;
    changing.current = true;
    const token = ++generation.current;
    setPending(true);
    try {
      const result = controls
        ? await api.updateZvz({ session_id: snapshot.session_id, ...controls })
        : await api.getZvzState(snapshot.session_id, snapshot.revision) ?? snapshot;
      if (token !== generation.current) return;
      if (result.session_id !== snapshot.session_id || result.revision !== snapshot.revision) {
        current.current = result;
        setSnapshot(result);
      }
      setOffline(false);
      if (snapshot.session_id === result.session_id) return result;
    } catch {
      if (token === generation.current) setOffline(true);
    } finally {
      changing.current = false;
      setPending(false);
    }
  }
  return { snapshot, pending, change: request, offline };
}

const tab = "pandora-press border-b-2 border-transparent py-2 text-[13px] font-medium text-zinc-300 hover:text-white aria-pressed:border-zinc-100 aria-pressed:text-white";
const action = "pandora-press rounded-lg border px-4 py-2.5 text-[13px] font-semibold disabled:opacity-50";
const primary = action + " border-white/50 bg-zinc-100 text-zinc-950 hover:bg-white";
const secondary = action + " border-white/25 bg-white/[0.07] text-zinc-100 hover:bg-white/[0.14]";
const step = "pandora-press rounded-md p-1.5 hover:bg-white/10 disabled:opacity-35";

export function ObjectiveCounter({ count, language, disabled, onChange }: {
  count: number;
  language: Language;
  disabled?: boolean;
  onChange: (delta: number) => void;
}) {
  const t = TEXT[language];
  return (
    <div className="flex items-center gap-1 text-[13px] text-zinc-300">
      <span className="mr-1">{t.officerObjectives}</span>
      <button type="button" className={step} disabled={disabled || count <= 0}
        aria-label={t.officerOneLess} onClick={() => onChange(-1)}><Minus size={15} /></button>
      <output className="font-display min-w-5 text-center text-base font-semibold tabular-nums text-zinc-50">{count}</output>
      <button type="button" className={step} disabled={disabled}
        aria-label={t.officerOneMore} onClick={() => onChange(1)}><Plus size={15} /></button>
    </div>
  );
}

const looterGrid = "grid grid-cols-[minmax(0,1.3fr)_6rem_minmax(0,1.6fr)_minmax(8rem,0.9fr)_minmax(8rem,0.9fr)_15px] items-center gap-4";

function Looter({ row, language }: { row: OfficerRow; language: Language }) {
  const t = TEXT[language];
  const [open, setOpen] = useState(false);
  const source = {
    chest: t.officerSourceChest, objective: t.officerSourceObjective,
    pvp: t.officerSourcePlayer, nontradable: t.nontradable,
  };
  const fmt = (n: number) => formatSilver(n, language);
  const count = row.quantity + row.bound.bags + row.bound.tomes;
  const value = (event: OfficerRow["events"][number]) =>
    event.nontradable_silver || event.quantity * event.estimated_unit_value;
  const top = row.events.reduce((best, item) => value(item) > value(best) ? item : best);
  const drop = liveLootDisplay(top.item_id, language === "es" ? top.name_es : top.name_en, language === "es");
  return (
    <li className="wl-defer border-t border-white/[0.07] [contain-intrinsic-block-size:auto_53px]">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className={looterGrid + " w-full py-2.5 text-left text-[13px] tabular-nums hover:text-white"}>
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="wrap-anywhere font-semibold text-zinc-100">{row.name}</span>
          {row.combat > 0 && <span title={t.officerCombatHint}
            className="rounded border border-crimson/30 bg-crimson/10 px-1.5 py-0.5 text-[11px] text-rose-200">
            {t.officerCombat} · {fmt(row.combat)}
          </span>}
        </span>
        <span className="text-right text-zinc-300">{fmt(count)} {count === 1 ? t.officerItem : t.officerItems}</span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-zinc-200" title={drop.name}>
          <AlbionItemIcon itemId={drop.icon} quality={top.quality} size={32} alt={drop.name} />
          <span className="wrap-anywhere">{drop.name}{top.enchantment > 0 && !drop.name.endsWith("." + top.enchantment) && ` .${top.enchantment}`}</span>
        </span>
        <span className="font-display text-right font-semibold text-champagne" title={t.officerTradable}>
          {row.quantity ? fmt(row.value) : "—"}
        </span>
        <span className="font-display text-right text-zinc-200" title={t.officerPersonal}>
          {row.bound.bags ? fmt(row.bound.silver) : "—"}
        </span>
        <ChevronDown size={15} className={open ? "rotate-180" : ""} />
      </button>
      {open && <LootList language={language} items={row.events} className="pb-3 text-xs text-zinc-300"
        searchText={item => [item.name_es, item.name_en, item.item_id, item.player_name].join(" ")}>
        {(event, index) => {
          const item = liveLootDisplay(event.item_id, language === "es" ? event.name_es : event.name_en, language === "es");
          return (
            <li key={index} className="flex items-center gap-3 py-1">
              <time className="text-zinc-400" dateTime={event.timestamp_utc}>{event.timestamp_utc.slice(11, 19)} UTC</time>
              <AlbionItemIcon itemId={item.icon} quality={event.quality} size={32} alt="" />
              <span className="truncate" title={item.name}>{item.name}</span>
              <span>×{fmt(event.quantity)}</span>
              <span className="ml-auto truncate text-zinc-400">{source[event.source]}{event.looted_from && ' · ' + event.looted_from}</span>
              {event.looted_in_combat && <span className="text-rose-200">{t.officerCombat}</span>}
              <span className="min-w-20 text-right">
                {event.source === "nontradable"
                  ? event.nontradable_silver ? fmt(event.nontradable_silver) : "—"
                  : event.estimated_unit_value ? fmt(event.quantity * event.estimated_unit_value) : t.officerUnknownValue}
              </span>
            </li>
          );
        }}
      </LootList>}
    </li>
  );
}

export const ZvzWorkspace = memo(function ZvzWorkspace({ language, active, zone, onStart }: {
  language: Language;
  active: boolean;
  zone: string | null;
  onStart: (data: ZvzSnapshot, activity: Mode, review: boolean, sample: boolean) => void;
}) {
  const t = TEXT[language];
  const [mode, setMode] = useState<Mode>("castles");
  const [showExternal, setShowExternal] = useState(false);
  const [demo, setDemo] = useState<ZvzSnapshot>();
  const live = useOfficerLedger(active && !demo);
  const snapshot = demo ?? live.snapshot;
  const offline = !demo && live.offline;
  const change = live.change;
  const guild = useMemo(() => summarizeLoot(snapshot?.guild_loot ?? []), [snapshot]);
  const external = useMemo(() => summarizeLoot(snapshot?.external_loot ?? []), [snapshot]);
  const disabled = !demo && (live.pending || !snapshot);
  const cta = mode === "zvz";
  const fmt = (n: number) => formatSilver(n, language);
  const scope = snapshot?.scope ?? "guild";
  async function open(review: boolean) {
    const latest = demo ?? await change();
    if (latest) onStart(latest, mode, review, !!demo);
  }

  return (
    <section className="pandora-glass loot-surface mt-4 min-h-0 flex-1 overflow-y-auto rounded-2xl tabular-nums">
      <header className="relative isolate flex min-h-[clamp(200px,28vh,360px)] flex-col justify-between gap-6 overflow-hidden px-6 pb-6 pt-3 xl:px-9 2xl:pb-9">
        <BannerArt src="/assets/banners/banner-39.jpg" />
        <div className="pointer-events-none absolute inset-0 bg-linear-to-r from-[#0c0b10]/85 via-black/25 to-transparent" />
        <div className="pointer-events-none absolute inset-0 bg-linear-to-t from-[#101014]/95 via-black/10 to-black/45" />
        <div className="relative flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col items-start gap-2">
            <div className="flex gap-1 rounded-full border border-white/15 bg-zinc-950/65 p-1 shadow-sm [&>button]:rounded-full [&>button]:border-0 [&>button]:px-4 [&>button[aria-pressed=true]]:bg-white/15" role="group" aria-label={t.officerModes}>
              <button type="button" className={tab} aria-pressed={!cta} onClick={() => { setDemo(undefined); setMode("castles"); }}>{t.officerCastles}</button>
              <button type="button" className={tab} aria-pressed={cta} onClick={() => setMode("zvz")}>{t.officerCta}</button>
            </div>
            <p className="text-xs text-zinc-300">{t.officerModeHint}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-200">
            {demo ? <span role="status">{t.localSample}</span> : zone && <span>{zone}</span>}
            <button type="button" className={secondary + " bg-zinc-950/55"} disabled={live.pending}
              title={t.localSample}
              onClick={() => {
                setShowExternal(false);
                if (demo) setDemo(undefined);
                else {
                  setMode("zvz");
                  setDemo(createCtaSample());
                }
              }}>
              {demo ? t.leaveSample : t.ctaLoad}
            </button>
          </div>
        </div>
        <div className="relative flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-display text-[clamp(24px,2.4vw,42px)] leading-tight font-semibold tracking-tight text-white">
              {snapshot?.guild_name || (cta ? t.officerCta : t.officerCastles)}
              {scope === "alliance" && snapshot?.alliance_name && <span className="ml-3 text-[0.65em] font-normal text-zinc-300">{snapshot.alliance_name}</span>}
            </h2>
            <dl className="mt-4 flex flex-wrap gap-y-3 divide-x divide-white/15">
              {([
                [t.officerTradable, guild.value, '×' + fmt(guild.quantity)],
                [t.officerPersonal, guild.bound.silver, '×' + fmt(guild.bound.bags)],
                [t.boundTomes, guild.bound.tomes, ""],
              ] as const).map(([label, amount, units]) => (
                <div key={label} className="px-5 first:pl-0 last:pr-0 xl:px-7">
                  <dt className="text-xs text-zinc-300">{label}</dt>
                  <dd className="font-display mt-1 flex items-baseline gap-2 text-2xl font-semibold text-champagne 2xl:text-3xl" title={fmt(amount)}>
                    {formatCompactSilver(amount, language)}
                    <span className="text-xs font-medium text-zinc-300">{units}</span>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button type="button" disabled={disabled || offline} className={secondary}
              onClick={() => void open(true)}>{t.officerReview}</button>
            <button type="button" disabled={disabled || offline} className={primary}
              onClick={() => void open(false)}>{t.splitLootBtn}</button>
          </div>
        </div>
      </header>

      <div className="px-6 pb-5 xl:px-9">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-white/10 py-3 text-[13px] text-zinc-300">
          {demo ? <span>{t.scopeGuild} · {fmt(demo.roster_count)}</span> :
          <div className="flex gap-5" role="group" aria-label={t.officerScope}>
            {(["guild", "alliance"] as const).map((value) => (
              <button type="button" key={value} className={tab} disabled={disabled} aria-pressed={scope === value}
                onClick={() => void change({ scope: value })}>{value === "guild" ? t.scopeGuild : t.scopeAlliance}</button>
            ))}
          </div>}
          <ObjectiveCounter count={snapshot?.chests_opened ?? 0} language={language} disabled={disabled}
            onChange={(objective_delta) => {
              if (demo) setDemo({ ...demo, chests_opened: Math.max(0, demo.chests_opened + objective_delta) });
              else void change({ objective_delta });
            }} />
          {!demo && <div className="flex flex-wrap items-center gap-4">
            <label className="flex cursor-pointer items-center gap-2" title={t.officerPhaseHint}>
              <input type="checkbox" className="accent-zinc-200" checked={snapshot?.loot_phase_open ?? false} disabled={disabled}
                onChange={(event) => void change({ loot_phase_open: event.target.checked })} />
              {t.officerLootPhase}
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="accent-zinc-200" checked={snapshot?.anti_trash ?? true} disabled={disabled}
                onChange={(event) => void change({ anti_trash: event.target.checked })} />
              {t.officerTrash}
            </label>
          </div>}
        </div>
        {!demo && <div className="flex flex-wrap items-center justify-between gap-2 pt-3 text-xs text-zinc-400">
          <p className="leading-relaxed">{t.officerAoi}</p>
          {!!snapshot?.roster_count && <span>{t.officerRoster} · {fmt(snapshot.roster_count)}</span>}
        </div>}
        {offline && <p role="status" className="text-sm text-zinc-200">{t.officerUnavailable}</p>}
        <div className="flex flex-wrap items-center justify-between gap-3 py-3">
          <h3 className="font-display text-base font-semibold">{t.officerLooters} · {fmt(guild.rows.length)}</h3>
          {guild.unpriced > 0 && <span className="mr-auto text-xs text-zinc-400">{t.officerUnknownValue} · {fmt(guild.unpriced)}</span>}
          <button type="button" aria-expanded={showExternal} onClick={() => setShowExternal(!showExternal)}
            className="flex items-center gap-2 text-[13px] font-medium text-zinc-300 hover:text-white">
            {t.officerRats} · {fmt(external.rows.length)}
            <ChevronDown size={15} className={showExternal ? "rotate-180" : ""} />
          </button>
        </div>
        {showExternal && <section aria-label={t.officerRats} className="mb-4 border-y border-white/10 py-2">
          <p className="pb-2 text-xs text-zinc-400">{t.officerRatsNote}</p>
          <LootList language={language} items={external.rows} className="max-h-64 overflow-y-auto">
            {row => <Looter key={row.name} row={row} language={language} />}
          </LootList>
        </section>}
        {guild.rows.length > 0 && (
          <div className={looterGrid + " py-2 text-right text-xs text-zinc-400"}>
            <span className="col-span-2 text-left">{t.colPlayer}</span>
            <span className="text-left">{t.officerDrop}</span>
            <span>{t.officerTradeSilver}</span>
            <span>{t.nontradable}</span>
          </div>
        )}
        <LootList language={language} items={guild.rows} className="text-zinc-200">
          {row => <Looter key={row.name} row={row} language={language} />}
        </LootList>
        {!guild.rows.length && !offline && <p className="py-6 text-center text-[13px] text-zinc-400">
          {!snapshot ? t.officerWaiting : snapshot.guild_name || snapshot.roster_count ? t.officerNoLoot : t.officerNoGuild}
        </p>}
      </div>
    </section>
  );
});
