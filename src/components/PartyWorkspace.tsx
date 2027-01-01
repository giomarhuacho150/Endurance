import { formatClock } from "../lib/clock.ts";
import { LootList } from "./LootList";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  X,
  Coins,
  Copy,
  Crown,
  HeartPulse,
  MapPin,
  PackageOpen,
  Shield,
  HandHeart,
  Swords,
  User,
  Users,
} from "lucide-react";
import { computeHourlyRate, equalShare, fraction, perSecond } from "../lib/combatMath";
import { formatSilver, parseUtcDate, TEXT } from "../lib/i18n";
import { untradableLoot, isUnlockNotification, liveLootDisplay, lootIconLabel } from "../lib/albionItems";
import { compareRanking, formatPartyHealingCopy, formatPartyRankingCopyText } from "../lib/party";
import { api, copyToClipboard } from "../lib/tauri";
import { fallbackShortWeaponName, weaponFamilyKey } from "../lib/weapons";
import type {
  AlbionServer,
  Language,
  LiveCombatPlayer,
  PartyLootFeedItem,
  PartyRole,
} from "../types/endurance";
import { SlidingIndicator } from "./TopNav";
import { AlbionItemIcon } from "./AlbionItemIcon";

type Metric = "damage" | "healing" | "damage_taken" | "silver" | "fame";
type RoleFilter = "all" | "dps" | "healer" | "tank_support";

interface PartyRow {
  member: LiveCombatPlayer;
  silver: number;
  quantity: number;
}

const ROLE_STYLES: Record<
  PartyRole,
  {
    color: string;
    es: string;
    en: string;
    icon: typeof Swords;
  }
> = {
  healer: {
    color: "#3fb97c",
    es: "Healer",
    en: "Healer",
    icon: HeartPulse,
  },
  dps: {
    color: "#dc6470",
    es: "DPS",
    en: "DPS",
    icon: Swords,
  },
  tank: {
    color: "#5b8def",
    es: "Tanque",
    en: "Tank",
    icon: Shield,
  },
  support: {
    color: "#D9AA52",
    es: "Soporte",
    en: "Support",
    icon: HandHeart,
  },
  unknown: {
    color: "#CBD5E1",
    es: "Grupo",
    en: "Party",
    icon: User,
  },
};

function PlayerLoot({ member, language }: { member: LiveCombatPlayer; language: Language }) {
  const es = language === "es";
  const t = TEXT[language];
  const drops = useMemo(() => member.looted_items
    .filter(item => item.quantity > 0 && !isUnlockNotification(item.item_id))
    .map(item => ({
      ...item,
      ...liveLootDisplay(item.item_id, es ? item.name_es : item.name_en, es),
      value: item.nontradable_silver || item.estimated_unit_value * item.quantity,
    })).sort((a, b) => b.value - a.value), [member.looted_items, es]);
  if (!drops.length) return <p className="px-5 py-4 text-sm text-zinc-400">{t.partyNoDrops}</p>;
  return (
    <LootList language={language} items={drops} searchText={item => item.name}
      className="max-h-[56vh] divide-y divide-white/[0.08] overflow-y-auto px-5 text-sm tabular-nums">
      {item => (
        <li key={item.item_id + ":" + item.quality} className="flex items-center gap-3.5 py-2.5">
          <AlbionItemIcon itemId={item.icon} quality={item.quality} size={44} alt={item.name} />
          <span className="min-w-0 flex-1 text-[15px] font-medium wrap-anywhere text-zinc-100" title={item.name}>
            {lootIconLabel(item.name, item.icon)}
          </span>
          <span className="shrink-0 text-right text-sm font-medium text-zinc-300 tabular-nums">×{formatSilver(item.quantity, language)}</span>
          <strong className="min-w-28 shrink-0 text-right font-display text-base font-semibold tabular-nums text-ice">
            {untradableLoot(item.item_id) ? t.nontradable : item.value > 0 ? formatSilver(item.value, language) : t.officerUnknownValue}
          </strong>
        </li>
      )}
    </LootList>
  );
}

type WorkspaceProps = Parameters<typeof PartyWorkspace>[0];

export function rankParty(
  filteredRows: (PartyRow & { role: PartyRole; resolvedWeapon: LiveCombatPlayer["weapon_id"]; weaponLabel: string | null })[],
  mode: Metric,
  session?: WorkspaceProps["session"],
  pvp?: WorkspaceProps["pvp"],
  kills?: Record<string, number> | null,
  includeRoster = false,
) {
  const credits = new Map(Object.entries(kills ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  if (mode !== "fame") return filteredRows.map(row => ({
    ...row, name: row.member.player_name, estimated: false, rate: null,
    value: mode === "silver" ? row.silver : row.member[mode] ?? 0,
  })).sort(compareRanking);
  const source = [...filteredRows];
  if (includeRoster) {
    const roster = new Set(source.map(row => row.member.player_name.toLowerCase()));
    for (const name of Object.keys(kills ?? {})) {
      if (!roster.has(name.toLowerCase())) source.push({
        member: { player_name: name, player_id: null, weapon_id: null, role: "unknown", is_leader: false,
          direct_silver: 0, damage: 0, healing: 0, looted_items: [] },
        silver: 0, quantity: 0, role: "unknown", resolvedWeapon: null, weaponLabel: null,
      });
    }
  }
  return source.map(row => {
    const { member } = row;
    const name = member.player_name;
    const estimated = !pvp && !member.is_local && member.fame == null;
    const fame = pvp ? credits.get(name.toLowerCase()) ?? 0
      : member.is_local ? session?.fame ?? 0 : member.fame ?? member.estimated_fame ?? 0;
    const rate = member.is_local && !pvp && session ? session.rate : computeHourlyRate(fame, session?.elapsed ?? 0);
    return { ...row, name, value: fame, estimated, rate: pvp && !fame ? null : rate };
  }).sort(compareRanking);
}

export function rankingTotal(rows: readonly { value: number; estimated: boolean }[]) {
  return rows.reduce((sum, row) => sum + (row.estimated ? 0 : row.value), 0);
}

export function PartyWorkspace({
  language,
  rows,
  silver,
  zone,
  feed: rawFeed,
  elapsedMs,
  onSplit,
  session,
  pvp,
  initialMode = "damage",
}: {
  language: Language;
  rows: PartyRow[];
  silver: number;
  zone: string | null;
  feed: PartyLootFeedItem[];
  elapsedMs: number;
  session?: { active: boolean; elapsed: number; fame: number; rate: number | null };
  pvp?: { server?: AlbionServer; guild?: string | null; player?: string; since?: number | null; zvz: boolean };
  initialMode?: Metric;
  onSplit?: (review: boolean) => void;
}) {
  const es = language === "es";
  const t = TEXT[language];
  const inspector = useRef<HTMLDialogElement>(null);
  const [playerId, setPlayerId] = useState<string>();
  const inspected = rows.find(({ member }) => (member.player_id ?? member.player_name) === playerId);
  useEffect(() => {
    if (!inspected) inspector.current?.close();
  }, [inspected]);
  const activeRows = rows.filter(row => !row.member.departed);
  const composition = ([
    ["unknown", ROLE_STYLES.unknown[language]],
    ["tank", t.partyTanks], ["healer", t.partyHealers], ["dps", "DPS"], ["support", t.partySupports],
  ] as const).map(([role, plural]) => ({
    role, plural, count: activeRows.filter(row => (row.member.role ?? "unknown") === role).length,
  })).filter(group => group.count);
  const share = equalShare(silver, rows.length);
  const fmt = (n: number) => formatSilver(n, language);
  const [mode, setMode] = useState<Metric>(initialMode);
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");

  const modes = [
    { key: "damage", label: es ? "Daño" : "Damage" },
    { key: "healing", label: es ? "Curación" : "Healing" },
    { key: "damage_taken", label: TEXT[language].partyTaken },
    { key: "silver", label: es ? "Botín" : "Loot" },
    { key: "fame", label: t.sessionFame },
  ] as const;

  const roleFilters: { key: RoleFilter; label: string }[] = [
    { key: "all", label: es ? "Todos" : "All" },
    { key: "dps", label: "DPS" },
    { key: "healer", label: es ? "Healers" : "Healers" },
    { key: "tank_support", label: es ? "Tanque / Soporte" : "Tank / Support" },
  ];

  const enrichedRows = useMemo(() => {
    return rows.map((row) => {
      const resolvedWeapon = row.member.weapon_id;
      const role = row.member.role ?? "unknown";
      const weaponLabel = resolvedWeapon
        ? fallbackShortWeaponName(weaponFamilyKey(resolvedWeapon), language)
        : null;
      return {
        ...row,
        resolvedWeapon,
        weaponLabel,
        role,
      };
    });
  }, [rows, language]);

  const filteredRows = useMemo(() => {
    if (roleFilter === "all") return enrichedRows;
    if (roleFilter === "dps") return enrichedRows.filter((r) => r.role === "dps");
    if (roleFilter === "healer")
      return enrichedRows.filter((r) => r.role === "healer");
    return enrichedRows.filter(
      (r) => r.role === "tank" || r.role === "support",
    );
  }, [enrichedRows, roleFilter]);

  const { server, guild, player, since, zvz } = pvp ?? {};
  const [kills, setKills] = useState<Record<string, number> | null>();
  useEffect(() => {
    setKills(undefined);
    const id = guild || player;
    if (mode !== "fame" || !id || !server || !since) return;
    const fetchKills = () => api.sessionKillFame(server, id, !!guild, since);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const result = await fetchKills().catch(() => null);
      if (stopped) return;
      setKills(result);
      timer = setTimeout(refresh, 60_000);
    }
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, [mode, server, guild, player, since]);

  const ranking = useMemo(() => rankParty(filteredRows, mode,
    session ?? { active: false, elapsed: elapsedMs, fame: 0, rate: null },
    pvp, kills, !!zvz && roleFilter === "all"),
    [filteredRows, mode, session, elapsedMs, pvp, kills, roleFilter, zvz]);

  const total = rankingTotal(ranking);
  const selected = modes.findIndex(m => m.key === mode);
  const [copied, setCopied] = useState<Metric>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const fameRate = (rate: number | null) => (rate == null ? "—" : fmt(rate)) + " " + t.sessionRateFame;
  async function handleCopyPartyMetric() {
    const members = ranking.map(row => row.member);
    const text = mode === "healing" ? formatPartyHealingCopy(members, elapsedMs, language)
      : mode === "damage" ? formatPartyRankingCopyText(members, mode, elapsedMs, language)
      : ["**Endurance · " + modes[selected].label + "**", "```text",
          ...ranking.filter(row => row.value > 0).map(({ name, value, estimated, rate }, i) =>
            (i + 1) + ". " + name + " · " + (estimated ? "Est. " : "") + fmt(value) +
            (mode === "fame" ? " · " + fameRate(rate) : mode === "silver" ? (es ? " plata" : " silver") : "")),
          "```"].join("\n");
    if (!text || !(await copyToClipboard(text))) return;
    setCopied(mode);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(undefined), 1800);
  }
  if (zvz && mode === "fame" && !Object.values(kills ?? {}).some(value => value > 0)) {
    const message = !since
      ? es ? "Inicia una sesión de combate para consultar la fama de las bajas." : "Start a combat session to see kill fame."
      : !server || !(guild || player) || kills === null
        ? es ? "Killboard no disponible. Comprueba el perfil y la conexión." : "Killboard unavailable. Check your profile and connection."
        : kills === undefined
          ? es ? "Consultando bajas en Killboard…" : "Loading kills from Killboard…"
          : es ? "Aún no hay bajas confirmadas. Killboard se consulta cada minuto." : "No confirmed kills yet. Killboard refreshes every minute.";
    return (
      <section role="status" className="endurance-glass mt-4 flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl p-6 text-center">
        <h2 className="font-display text-xl font-semibold text-white">{t.combatTabZvz} · {t.sessionFame}</h2>
        <p className="text-sm text-zinc-300">{message}</p>
      </section>
    );
  }
  const header =
    "flex min-h-[clamp(52px,6.5vh,66px)] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2.5 2xl:px-5";
  const panel =
    "flex min-h-0 flex-col endurance-glass loot-surface rounded-2xl tabular-nums";
  const title = "font-display text-[17px] font-semibold 2xl:text-[18px]";
  const label = "flex items-center gap-1.5 text-xs font-medium text-zinc-400";
  const figure =
    "font-display mt-1.5 wrap-anywhere text-[clamp(22px,2.2vw,36px)] font-semibold leading-tight text-ice";

  return (
    <>
      <dialog ref={inspector} aria-labelledby="party-player-title"
        className="chest-player-card m-auto max-h-[86vh] w-[94vw] max-w-xl rounded-2xl p-0 text-ice backdrop:bg-black/55"
        onClose={() => setPlayerId(undefined)}
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}>
        <div className="flex max-h-[85vh] flex-col">
          <header className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
            <h2 id="party-player-title" className="font-display truncate text-xl font-semibold text-white">
              {t.partyLootDetails.replace("{player}", inspected?.member.player_name ?? "")}
            </h2>
            <button type="button" aria-label={t.close} onClick={() => inspector.current?.close()}
              className="rounded-full p-2 text-zinc-300 hover:bg-white/10 hover:text-white"><X size={18} /></button>
          </header>
          {inspected && <>
            <PlayerLoot member={inspected.member} language={language} />
            <dl className="space-y-1.5 border-t border-white/10 px-5 py-4 text-sm text-zinc-300 tabular-nums">
              {inspected.member.direct_silver > 0 && (
                <div className="flex items-baseline justify-between gap-3">
                  <dt>{t.partyDirectSilver}</dt>
                  <dd className="font-display text-base font-semibold tabular-nums text-ice">{fmt(inspected.member.direct_silver)}</dd>
                </div>
              )}
              <div className="flex items-baseline justify-between gap-3">
                <dt className="font-medium text-zinc-200">{t.partyLootTotal}</dt>
                <dd className="font-display text-2xl font-semibold tabular-nums text-ice">{fmt(inspected.silver)}</dd>
              </div>
            </dl>
          </>}
        </div>
      </dialog>
      <section className="endurance-glass my-4 flex shrink-0 flex-wrap items-center gap-4 rounded-2xl px-5 py-3.5 tabular-nums">
        <dl className="grid min-w-0 flex-[1_1_37rem] grid-cols-[1fr_1fr_minmax(19rem,1.4fr)] items-center divide-x divide-white/[0.08] [&>div]:px-[clamp(10px,1.4vw,28px)] [&>div:first-child]:pl-1">
          <div>
            <dt className={label}>
              <Coins size={15} />
              {es ? "Botín total del grupo" : "Total party loot"}
            </dt>
            <dd className={figure}>{fmt(silver)}</dd>
          </div>
          <div>
            <dt className={label}>
              {es ? "Estimado por persona" : "Estimate per player"}
            </dt>
            <dd className={figure}>
              {share ? fmt(share.each) : "—"}
              {share && share.remainder > 0 && (
                <span className="ml-2 text-[11px] font-medium text-zinc-400">
                  {es ? "Resto" : "Remainder"} {fmt(share.remainder)}
                </span>
              )}
            </dd>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <dt className={label}>
              <Users size={14} />
              {t.participantsTitle} · {activeRows.length}
            </dt>
            <dd className="flex items-center gap-x-1.5 text-[11px] text-zinc-200 2xl:text-xs">
              {composition.map(({ role, plural, count }) => (
                <span key={role} className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span aria-hidden className="size-1.5 rounded-full" style={{ backgroundColor: ROLE_STYLES[role].color }} />
                  {count} {count === 1 ? ROLE_STYLES[role][language] : plural}
                </span>
              ))}
            </dd>
          </div>
        </dl>
        <span className="flex min-w-0 max-w-[18%] items-center gap-1.5 text-[13px] text-zinc-300">
          <MapPin size={15} className="shrink-0 text-zinc-400" />
          <span className="truncate" title={zone || TEXT[language].zoneWaiting}>
            {zone || TEXT[language].zoneWaiting}
          </span>
        </span>
        {onSplit && <button type="button" className="endurance-press text-[13px] font-medium text-zinc-300 hover:text-white"
          onClick={() => onSplit(true)}>{TEXT[language].officerReview}</button>}
        {onSplit && <button
          type="button"
          onClick={() => onSplit(false)}
          className="relative endurance-press border border-white/[0.16] bg-white/[0.10] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] hover:border-white/35 hover:bg-white/[0.14] hover:text-zinc-50 font-semibold inline-flex h-11 shrink-0 items-center gap-2 rounded-lg px-5 2xl:px-6"
        >
          <Coins size={17} />
          {es ? "Repartir Loot" : "Split loot"}
        </button>}
      </section>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,55fr)_minmax(0,45fr)]">
        <section className={panel}>
          <div className={header}>
            <div className="flex flex-wrap items-center gap-2.5">
              <div
                className="flex items-center gap-1"
                role="group"
                aria-label={es ? "Filtrar por rol" : "Filter by role"}
              >
                {roleFilters.map((rf) => {
                  const active = roleFilter === rf.key;
                  return (
                    <button
                      key={rf.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setRoleFilter(rf.key)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                        active
                          ? "bg-white/10 text-sapphire"
                          : "text-zinc-300 hover:text-white"
                      }`}
                    >
                      {rf.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              className="relative flex gap-1 rounded-full bg-white/[0.05] p-1"
              role="group"
              aria-label={es ? "Métrica" : "Metric"}
            >
              <SlidingIndicator active={mode} />
              {modes.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={mode === key}
                  onClick={() => setMode(key)}
                  className="relative endurance-press endurance-sunlight-hover rounded-full px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-zinc-50 aria-pressed:text-zinc-50 2xl:px-3.5"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {mode === "damage" && session?.active && !rows.some(row => row.member.damage > 0) && (
            <p className="px-4 py-2 text-xs text-zinc-400">{es ? "Acércate al combate para capturar el daño de tu party." : "Move closer to combat to capture party damage."}</p>
          )}
          {mode === "fame" && pvp && <p role="status" className="px-4 py-2 text-xs text-zinc-400">
            {!server || !(guild || player) || !since || kills === null
              ? es ? "Killboard no disponible" : "Killboard unavailable"
              : kills === undefined ? es ? "Consultando bajas…" : "Loading kills…"
              : es ? "Fama de bajas confirmadas · Killboard" : "Confirmed kill fame · Killboard"}
          </p>}
          <ol className="loot-scroll flex min-h-0 flex-1 flex-col divide-y divide-white/[0.06] overflow-y-auto px-3 2xl:px-3.5">
            {ranking.length === 0 ? (
              <li className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-[13px] text-zinc-400">
                <Users size={22} strokeWidth={1.5} />
                {es
                  ? "No hay integrantes para este filtro de rol."
                  : "No party members match this role filter."}
              </li>
            ) : (
              ranking.map(
                (
                  {
                    member,
                    value,
                    estimated, rate, quantity,
                    resolvedWeapon,
                    weaponLabel,
                    role,
                  },
                  i,
                ) => {
                  const roleMeta = ROLE_STYLES[role];
                  const leader = i === 0 && value > 0;
                  const pct = (fraction(value, total) * 100).toFixed(1);
                  const ratio = fraction(value, mode === "damage_taken" ? total : ranking[0].value);
                  const itemLabel = es
                    ? quantity === 1 ? "objeto" : "objetos"
                    : quantity === 1 ? "item" : "items";
                  const silverWord = es ? "plata" : "silver";
                  const directSilver = Math.max(0, Math.round(member.direct_silver || 0));
                  const itemsSilver = Math.max(0, value - directSilver);
                  let lootBreakdown: string;
                  if (quantity > 0 && directSilver > 0) {
                    const itemsPart = itemsSilver > 0
                      ? `${fmt(quantity)} ${itemLabel} (${fmt(itemsSilver)})`
                      : `${fmt(quantity)} ${itemLabel}`;
                    lootBreakdown = `${itemsPart} + ${fmt(directSilver)} ${silverWord}`;
                  } else if (quantity > 0) {
                    lootBreakdown = itemsSilver > 0
                      ? `${fmt(quantity)} ${itemLabel} (${fmt(itemsSilver)})`
                      : `${fmt(quantity)} ${itemLabel}`;
                  } else if (directSilver > 0) {
                    lootBreakdown = `${fmt(directSilver)} ${silverWord}`;
                  } else {
                    lootBreakdown = es ? "Sin botín" : "No loot";
                  }
                  const secondaryText = mode === "fame" ? fameRate(rate) : mode === "silver"
                    ? lootBreakdown
                    : fmt(perSecond(value, elapsedMs)) + (mode === "damage_taken" ? " " + TEXT[language].partyPerSecond : mode === "damage" ? " DPS" : " HPS");

                  const id = member.player_id ?? member.player_name;
                  const rowClass = "relative flex min-h-16 w-full items-center gap-2.5 overflow-hidden py-2.5 pr-3.5 pl-2.5 text-left";
                  const content = (
                    <>
                      <span
                        aria-hidden
                        className="absolute left-0 bottom-0 h-0.5 rounded-full"
                        style={{
                          width: `${ratio * 100}%`,
                          background: roleMeta.color,
                        }}
                      />

                      <span
                        className={`font-display relative w-7 shrink-0 text-center text-[13px] font-bold ${leader ? "text-white" : "text-zinc-400"}`}
                      >
                        #{i + 1}
                      </span>

                      <AlbionItemIcon
                        itemId={resolvedWeapon ?? ""}
                        alt={weaponLabel ?? member.player_name}
                        size={40}
                        fallbackIcon={roleMeta.icon}
                        hideTitle className="relative shrink-0 border-0! bg-transparent!"
                      />

                      <span className="relative min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span
                            className="truncate text-[14px] font-semibold text-white"
                            title={member.player_name}
                          >
                            {member.player_name}
                          </span>
                          {member.departed && <span className="text-xs text-zinc-400">{TEXT[language].partyLeft}</span>}
                          {member.is_leader && (
                            <Crown
                              size={13}
                              aria-label={es ? "Líder" : "Leader"}
                              className="shrink-0 text-sapphire"
                            />
                          )}
                          <span
                            className="shrink-0 text-[11px] font-semibold"
                            style={{ color: roleMeta.color }}
                          >
                            {es ? roleMeta.es : roleMeta.en}
                          </span>
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-zinc-300" title={secondaryText}>
                          {secondaryText}
                        </span>
                      </span>

                      <span className="relative shrink-0 text-right">
                        <strong
                          className="font-display block text-base leading-tight font-bold text-ice 2xl:text-[17px]"
                        >
                          {estimated && "Est. "}{mode === "fame" && pvp && !value ? "—" : fmt(value)}
                        </strong>
                        <span className="text-[11px] font-medium text-zinc-300">
                          {mode === "fame" ? (estimated ? es ? "Estimado" : "Estimated" : "") : (es ? pct.replace(".", ",") : pct) + "%"}
                        </span>
                      </span>
                    </>
                  );
                  return (
                    <li key={id} className="shrink-0">
                      {mode === "silver" ? (
                        <button type="button" aria-haspopup="dialog"
                          title={t.partyLootDetails.replace("{player}", member.player_name)}
                          onClick={() => {
                            setPlayerId(id);
                            inspector.current?.showModal();
                          }}
                          className={rowClass + " hover:bg-white/[0.06]"}
                        >
                          {content}
                          <ChevronRight size={14} className="relative shrink-0" />
                        </button>
                      ) : <div className={rowClass}>{content}</div>}
                    </li>
                  );
                },
              )
            )}
          </ol>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-2xl border-t border-white/[0.08] bg-white/[0.03] px-4 py-2 text-xs font-medium text-zinc-300 2xl:px-5">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="text-balance">
                {es
                  ? ["Daño total", "Curación total", TEXT.es.partyTakenTotal, "Botín total", "Fama medida"][selected]
                  : ["Total damage", "Total healing", TEXT.en.partyTakenTotal, "Total loot", "Measured fame"][selected]}
              </span>
              <strong className="font-display text-base text-ice">
                {mode === "fame" && pvp && !kills ? "—" : fmt(total)}
              </strong>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                aria-live="polite"
                disabled={!ranking.some(row => row.value > 0)}
                onClick={() => void handleCopyPartyMetric()}
                className={`endurance-press inline-flex h-7.5 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
                  copied === mode
                    ? "border-white/40 bg-white/10 text-zinc-50"
                    : "border-white/[0.10] bg-white/[0.05] text-zinc-200 hover:border-white/[0.20] hover:bg-white/[0.10] hover:text-white"
                }`}
              >
                {copied === mode ? (
                  <>
                    <Check size={12.5} className="shrink-0 text-zinc-50" />
                    <span>{es ? "Copiado" : "Copied"}</span>
                  </>
                ) : (
                  <>
                    <Copy size={12} className="shrink-0 text-zinc-300" />
                    <span>{es ? "Copiar " : "Copy "}{modes[selected].label}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </section>

        <section className={panel}>
          <div className={header}>
            <h2 className={title}>{es ? "Botín en vivo" : "Live loot"}</h2>
          </div>
          <LootFeed language={language} items={rawFeed} hasSilver={silver > 0} />
        </section>
      </div>
    </>
  );
}

// observeParty preserves feed identity across combat-only updates.
const LootFeed = memo(function LootFeed({
  items,
  language,
  hasSilver,
}: { items: PartyLootFeedItem[]; language: Language; hasSilver: boolean }) {
  const es = language === "es";
  const fmt = (n: number) => formatSilver(n, language);
  const feed = useMemo(() => items.filter(item => !isUnlockNotification(item.item_id)), [items]);
  return !feed.length ? (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-zinc-400">
      <PackageOpen size={28} strokeWidth={1.5} />
      {hasSilver ? TEXT[language].partyDirectSilver : es
        ? "Esperando el primer objeto del grupo"
        : "Waiting for the first party drop"}
    </div>
  ) : (
    <LootList items={feed} language={language} liveLimit={150}
      searchText={item => [item.name_es, item.name_en, item.item_id, item.player_name].join(" ")}
      className="min-h-0 flex-1 divide-y divide-white/[0.06] overflow-y-auto">
      {item => {
        const { icon, name } = liveLootDisplay(
          item.item_id,
          (es ? item.name_es : item.name_en) || item.item_name,
          es,
        );
        const time =
          formatClock(item.picked_at_ms || parseUtcDate(item.timestamp), { utc: true, seconds: true });
        return (
          <li
            key={item.picked_at_ms + ":" + item.id}
            className="flex min-h-[clamp(60px,7.2vh,74px)] items-center gap-3 px-4 py-2.5 hover:bg-white/[0.05] 2xl:px-5"
          >
            <AlbionItemIcon
              itemId={icon}
              quality={item.quality}
              size={40}
              alt={name}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold 2xl:text-sm">
                <span className="truncate" title={name}>
                  {lootIconLabel(name, icon)}
                </span>
              </div>
              <div
                className="mt-0.5 truncate text-xs text-slate-300"
                title={item.player_name}
              >
                {item.player_name}
                {item.quantity > 1 && ` · ×${fmt(item.quantity)}`}
              </div>
            </div>
            <div className="text-right">
              <div className="font-display text-[15px] font-semibold text-ice">
                {untradableLoot(item.item_id) ? TEXT[language].nontradable : item.total_price > 0 ? fmt(item.total_price) : TEXT[language].officerUnknownValue}
              </div>
              <time
                className="text-[11px] text-zinc-400"
                dateTime={item.timestamp}
              >
                {time}
              </time>
            </div>
          </li>
        );
      }}
    </LootList>
  );
});
