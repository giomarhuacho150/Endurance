import { LootList } from "./LootList";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Minus, Plus, X } from "lucide-react";
import { liveLootDisplay } from "../lib/albionItems";
import { formatCompactSilver, formatSilver, TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import { createCtaSample } from "../lib/zvzExample";
import { summarizeLoot, type OfficerRow } from "../lib/zvz";
import type { Language, ZvzControls, ZvzSnapshot } from "../types/pandora";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { BannerArt } from "./BannerArt";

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

const tab = "pandora-press border-b-2 border-transparent py-2 text-[13px] font-medium text-zinc-300 hover:text-white aria-pressed:border-sapphire-deep aria-pressed:text-sapphire";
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

function Looter({ row, language, ally, onInspect }: { row: OfficerRow; language: Language; ally?: boolean; onInspect: () => void }) {
  const t = TEXT[language];
  const fmt = (n: number) => formatSilver(n, language);
  const count = row.quantity + row.bound.bags + row.bound.tomes;
  const value = (event: OfficerRow["events"][number]) =>
    event.nontradable_silver || event.quantity * event.estimated_unit_value;
  const top = row.events.reduce((best, item) => value(item) > value(best) ? item : best);
  const drop = liveLootDisplay(top.item_id, language === "es" ? top.name_es : top.name_en, language === "es");
  return (
    <li className="wl-defer border-t border-white/[0.07] [contain-intrinsic-block-size:auto_53px]">
      <button type="button" aria-haspopup="dialog" onClick={onInspect}
        className={looterGrid + " w-full py-2.5 text-left text-[13px] tabular-nums hover:text-white"}>
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="wrap-anywhere font-semibold text-zinc-100">{row.name}</span>
          {ally && <span className="text-[11px] text-zinc-300">
            {t.officerAlly}
          </span>}
          {row.combat > 0 && <span title={t.officerCombatHint}
            className="text-[11px] text-crimson">
            {t.officerCombat} · {fmt(row.combat)}
          </span>}
        </span>
        <span className="text-right text-zinc-300">{fmt(count)} {count === 1 ? t.officerItem : t.officerItems}</span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-zinc-200" title={drop.name}>
          <AlbionItemIcon itemId={drop.icon} quality={top.quality} size={32} alt={drop.name} />
          <span className="wrap-anywhere">{drop.name}{top.enchantment > 0 && !drop.name.endsWith("." + top.enchantment) && ` .${top.enchantment}`}</span>
        </span>
        <span className="font-display text-right font-semibold text-ice" title={t.officerTradable}>
          {row.quantity ? fmt(row.value) : "—"}
        </span>
        <span className="font-display text-right text-ice" title={t.officerPersonal}>
          {row.bound.bags ? fmt(row.bound.silver) : "—"}
        </span>
        <ChevronRight size={15} />
      </button>
    </li>
  );
}

function LooterDetails({ row, language, onClose }: { row: OfficerRow; language: Language; onClose: () => void }) {
  const t = TEXT[language];
  const fmt = (n: number) => formatSilver(n, language);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const source = {
    chest: t.officerSourceChest, objective: t.officerSourceObjective,
    pvp: t.officerSourcePlayer, nontradable: t.nontradable,
  };
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="looter-name"
      className="chest-player-card m-auto w-[min(760px,92vw)] rounded-2xl p-4 text-ice backdrop:bg-black/50"
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div className="flex max-h-[76vh] flex-col">
        <header className="flex items-center justify-between border-b border-white/10 pb-2">
          <h3 id="looter-name" className="font-display font-semibold">{row.name}</h3>
          <button type="button" aria-label={t.close} onClick={() => dialog.current?.close()}><X size={16} /></button>
        </header>
      <LootList language={language} items={row.events} className="min-h-0 overflow-y-auto py-3 text-xs text-zinc-300"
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
              {event.looted_in_combat && <span className="text-crimson">{t.officerCombat}</span>}
              <span className="min-w-20 text-right font-display text-ice">
                {event.source === "nontradable"
                  ? event.nontradable_silver ? fmt(event.nontradable_silver) : "—"
                  : event.estimated_unit_value ? fmt(event.quantity * event.estimated_unit_value) : t.officerUnknownValue}
              </span>
            </li>
          );
        }}
      </LootList>
      </div>
    </dialog>
  );
}

export const ZvzWorkspace = memo(function ZvzWorkspace({ language, active, zone, onStart }: {
  language: Language;
  active: boolean;
  zone: string | null;
  onStart: (data: ZvzSnapshot, review: boolean, sample: boolean) => void;
}) {
  const t = TEXT[language];
  const [showExternal, setShowExternal] = useState(false);
  const [sample, setSample] = useState<{ now: number; scope: ZvzSnapshot["scope"]; chests: number }>();
  const demo = useMemo(() => sample && {
    ...createCtaSample(sample.now, sample.scope),
    chests_opened: sample.chests, objectives: sample.chests,
  }, [sample]);
  const live = useOfficerLedger(active && !demo);
  const snapshot = demo ?? live.snapshot;
  const offline = !demo && live.offline;
  const change = live.change;
  const guild = useMemo(() => summarizeLoot(snapshot?.guild_loot ?? []), [snapshot]);
  const external = useMemo(() => summarizeLoot(snapshot?.external_loot ?? []), [snapshot]);
  const visible = showExternal ? external : guild;
  const [inspected, setInspected] = useState<string>();
  const selected = visible.rows.find(row => row.name === inspected);
  const disabled = !demo && (live.pending || !snapshot);
  const fmt = (n: number) => formatSilver(n, language);
  const scope = snapshot?.scope ?? "guild";
  async function open(review: boolean) {
    const latest = demo ?? await change();
    if (latest) onStart(latest, review, !!demo);
  }

  return (
    <section className="pandora-glass loot-surface mt-4 min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] rounded-2xl tabular-nums">
      <header className="relative isolate flex min-h-[clamp(200px,28vh,360px)] flex-col justify-between gap-6 overflow-hidden px-6 pb-6 pt-3 xl:px-9 2xl:pb-9">
        <BannerArt src="/assets/banners/banner-39.jpg" />
        <div className="pointer-events-none absolute inset-0 bg-linear-to-r from-[#0c0b10]/85 via-black/25 to-transparent" />
        <div className="pointer-events-none absolute inset-0 bg-linear-to-t from-[#101014]/95 via-black/10 to-black/45" />
        <div className="relative flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-5 rounded-xl bg-black/35 px-4" role="group" aria-label={t.officerScope}>
            {(["guild", "alliance"] as const).map(value => (
              <button type="button" key={value} className={tab} disabled={disabled} aria-pressed={scope === value}
                onClick={() => {
                  if (sample) setSample({ ...sample, scope: value });
                  else void change({ scope: value });
                }}>
                {value === "guild" ? t.scopeGuild : t.scopeAlliance}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-200">
            {demo ? <span role="status">{t.localSample}</span> : zone && <span>{zone}</span>}
            <button type="button" className={demo ? secondary : action + " border-sapphire/60 bg-[#173461]/95 text-ice hover:bg-[#244e89]"} disabled={live.pending}
              title={t.localSample}
              onClick={() => {
                setShowExternal(false);
                setSample(demo ? undefined : { now: Date.now(), scope: "alliance", chests: 3 });
              }}>
              {demo ? t.leaveSample : t.ctaLoad}
            </button>
          </div>
        </div>
        <div className="relative grid items-end gap-4 xl:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0">
            <h2 className="font-display truncate text-[clamp(24px,2.4vw,42px)] leading-tight font-semibold tracking-tight text-white">
              {snapshot?.guild_name || t.combatTabZvz}
              <span aria-hidden={scope !== "alliance"}
                className="ml-3 text-[0.65em] font-normal text-zinc-300 aria-hidden:opacity-0 motion-safe:transition-opacity motion-safe:duration-[320ms] motion-safe:ease-[var(--wl-ease)]">
                {snapshot?.alliance_name}
              </span>
            </h2>
            <dl aria-live="polite" className="mt-4 grid grid-cols-[1fr_1.2fr_1.2fr_0.7fr] divide-x divide-white/15">
              {([
                [t.officerLooters, guild.rows.length, ""],
                [t.officerTradable, guild.value, '×' + fmt(guild.quantity)],
                [t.officerPersonal, guild.bound.silver, '×' + fmt(guild.bound.bags)],
                [t.boundTomes, guild.bound.tomes, ""],
              ] as const).map(([label, amount, units]) => (
                <div key={label} className="min-w-0 px-3 first:pl-0 last:pr-0 2xl:px-5">
                  <dt className="text-xs text-zinc-300">{label}</dt>
                  <dd className="font-display mt-1 flex items-baseline gap-1 text-[clamp(18px,1.65vw,24px)] font-semibold text-ice 2xl:text-3xl" title={fmt(amount)}>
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
          <ObjectiveCounter count={snapshot?.chests_opened ?? 0} language={language} disabled={disabled}
            onChange={(objective_delta) => {
              if (sample) setSample({ ...sample, chests: Math.max(0, sample.chests + objective_delta) });
              else void change({ objective_delta });
            }} />
          <span title={t.officerCombatHint} className={guild.rows.some(row => row.combat) ? "font-semibold text-crimson" : "text-zinc-300"}>
            {t.officerCombat} · {fmt(guild.rows.reduce((sum, row) => sum + row.combat, 0))}
          </span>
          {!demo && <div className="flex flex-wrap items-center gap-4">
            <label className="flex cursor-pointer items-center gap-2" title={t.officerPhaseHint}>
              <input type="checkbox" className="accent-sapphire" checked={snapshot?.loot_phase_open ?? false} disabled={disabled}
                onChange={(event) => void change({ loot_phase_open: event.target.checked })} />
              {t.officerLootPhase}
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="accent-sapphire" checked={snapshot?.anti_trash ?? true} disabled={disabled}
                onChange={(event) => void change({ anti_trash: event.target.checked })} />
              {t.officerTrash}
            </label>
          </div>}
        </div>
        {offline && <p role="status" className="text-sm text-zinc-200">{t.officerUnavailable}</p>}
        <section aria-label={showExternal ? t.officerRats : t.officerLooters}>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 py-2">
            <div className="flex items-center gap-5" role="group" aria-label={t.officerLooters}>
              <button type="button" className={tab} aria-pressed={!showExternal} onClick={() => setShowExternal(false)}>
                {t.officerLooters}
              </button>
              <button type="button" className={tab} aria-pressed={showExternal} onClick={() => setShowExternal(true)}>
                {t.officerRats} · {fmt(external.rows.length)}
              </button>
            </div>
            {showExternal && <p className="ml-auto text-right text-xs text-zinc-400">{t.officerRatsNote}</p>}
            {visible.unpriced > 0 && <span className="text-xs text-zinc-400">{t.officerUnknownValue} · {fmt(visible.unpriced)}</span>}
          </div>
          {visible.rows.length > 0 && (
            <div className={looterGrid + " py-2 text-right text-xs text-zinc-400"}>
              <span className="col-span-2 text-left">{t.colPlayer}</span>
              <span className="text-left">{t.officerDrop}</span>
              <span>{t.officerTradeSilver}</span>
              <span>{t.nontradable}</span>
            </div>
          )}
          <LootList key={String(showExternal)} language={language} items={visible.rows} className="text-zinc-200">
            {row => <Looter key={row.name} row={row} language={language} onInspect={() => setInspected(row.name)} ally={!showExternal && demo?.allies.has(row.name)} />}
          </LootList>
          {selected && <LooterDetails row={selected} language={language} onClose={() => setInspected(undefined)} />}
          {!showExternal && !guild.rows.length && !offline && <p className="py-6 text-center text-[13px] text-zinc-400">
            {!snapshot ? t.officerWaiting : snapshot.guild_name || snapshot.roster_count ? t.officerNoLoot : t.officerNoGuild}
          </p>}
        </section>
      </div>
    </section>
  );
});
