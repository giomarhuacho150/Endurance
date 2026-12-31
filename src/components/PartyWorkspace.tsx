import { LootList } from "./LootList";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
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
import { equalShare, fraction, perSecond } from "../lib/combatMath";
import { formatSilver, TEXT } from "../lib/i18n";
import { isUnlockNotification, liveLootDisplay, parseItemTier } from "../lib/albionItems";
import { formatPartyHealingCopy, formatPartyRankingCopyText } from "../lib/party";
import { copyToClipboard } from "../lib/tauri";
import { fallbackShortWeaponName, weaponFamilyKey } from "../lib/weapons";
import type {
  Language,
  LiveCombatPlayer,
  PartyLootFeedItem,
  PartyRole,
} from "../types/pandora";
import { SlidingIndicator } from "./TopNav";
import { AlbionItemIcon } from "./AlbionItemIcon";

type Metric = "damage" | "healing" | "damage_taken" | "silver";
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
    color: "#b6a4ed",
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
      tier: parseItemTier(item.item_id),
    })).sort((a, b) => b.value - a.value), [member.looted_items, es]);
  if (!drops.length) return <p className="px-4 py-3 text-xs text-zinc-400">{t.partyNoDrops}</p>;
  return (
    <LootList language={language} items={drops} searchText={item => item.name}
      className="max-h-64 divide-y divide-white/[0.07] overflow-y-auto px-4 text-xs tabular-nums">
      {(item, index) => (
        <li key={index} className="flex items-center gap-2.5 py-1.5">
          <AlbionItemIcon itemId={item.icon} quality={item.quality} size={32} alt={item.name} />
          <span className="min-w-0 flex-1 wrap-anywhere text-zinc-100">{item.name}
            {item.tier > 0 && <span className="ml-2 whitespace-nowrap text-zinc-400">
              T{item.tier}{item.enchantment > 0 && `.${item.enchantment}`}
            </span>}
          </span>
          <span className="text-right text-zinc-300">×{formatSilver(item.quantity, language)}</span>
          <strong className="min-w-20 text-right font-display text-ice">
            {item.value > 0 ? formatSilver(item.value, language) : t.officerUnknownValue}
          </strong>
        </li>
      )}
    </LootList>
  );
}

export function PartyWorkspace({
  language,
  rows,
  silver,
  zone,
  feed: rawFeed,
  elapsedMs,
  onSplit,
}: {
  language: Language;
  rows: PartyRow[];
  silver: number;
  zone: string | null;
  feed: PartyLootFeedItem[];
  elapsedMs: number;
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
    ["tank", t.partyTanks], ["healer", t.partyHealers], ["dps", "DPS"], ["support", t.partySupports],
  ] as const).map(([role, plural]) => ({
    role, plural, count: activeRows.filter(row => row.member.role === role).length,
  })).filter(group => group.count);
  const share = equalShare(silver, rows.length);
  const fmt = (n: number) => formatSilver(n, language);
  const [mode, setMode] = useState<Metric>("damage");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");

  const modes = [
    { key: "damage", label: es ? "Daño" : "Damage" },
    { key: "healing", label: es ? "Curación" : "Healing" },
    { key: "damage_taken", label: TEXT[language].partyTaken },
    { key: "silver", label: es ? "Botín" : "Loot" },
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

  const ranking = useMemo(() => {
    return filteredRows
      .map((row) => {
        const value = mode === "silver" ? row.silver : row.member[mode] ?? 0;
        return { ...row, value };
      })
      .sort((a, b) => b.value - a.value || b.silver - a.silver);
  }, [filteredRows, mode]);

  const total = ranking.reduce((sum, row) => sum + row.value, 0);
  const first = ranking[0]?.value ?? 0;
  const selected = modes.findIndex((m) => m.key === mode);
  const partyMembers = useMemo(() => rows.map((r) => r.member), [rows]);
  const partyDamageTotal = useMemo(
    () => rows.reduce((sum, r) => sum + Math.max(0, Math.trunc(r.member.damage || 0)), 0),
    [rows],
  );
  const partyHealingTotal = useMemo(
    () => rows.reduce((sum, r) => sum + Math.max(0, Math.trunc(r.member.healing || 0)), 0),
    [rows],
  );
  const [copiedDamage, setCopiedDamage] = useState(false);
  const [copiedHealing, setCopiedHealing] = useState(false);
  const damageCopyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const healingCopyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (damageCopyTimer.current) clearTimeout(damageCopyTimer.current);
      if (healingCopyTimer.current) clearTimeout(healingCopyTimer.current);
    };
  }, []);

  async function handleCopyPartyMetric(kind: "damage" | "healing") {
    const text =
      kind === "healing"
        ? formatPartyHealingCopy(partyMembers, elapsedMs, language)
        : formatPartyRankingCopyText(partyMembers, "damage", elapsedMs, language);
    if (!text) return;
    if (!(await copyToClipboard(text))) return;
    if (kind === "damage") {
      setCopiedDamage(true);
      if (damageCopyTimer.current) clearTimeout(damageCopyTimer.current);
      damageCopyTimer.current = setTimeout(() => setCopiedDamage(false), 1800);
    } else {
      setCopiedHealing(true);
      if (healingCopyTimer.current) clearTimeout(healingCopyTimer.current);
      healingCopyTimer.current = setTimeout(() => setCopiedHealing(false), 1800);
    }
  }
  const header =
    "flex min-h-[clamp(52px,6.5vh,66px)] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2.5 2xl:px-5";
  const panel =
    "flex min-h-0 flex-col pandora-glass loot-surface rounded-2xl tabular-nums";
  const title = "font-display text-[17px] font-semibold 2xl:text-[18px]";
  const label = "flex items-center gap-1.5 text-xs font-medium text-zinc-400";
  const figure =
    "font-display mt-1.5 wrap-anywhere text-[clamp(22px,2.2vw,36px)] font-semibold leading-tight";

  return (
    <>
      <dialog ref={inspector} aria-labelledby="party-player-title"
        className="chest-player-card m-auto max-h-[85vh] w-[min(520px,92vw)] rounded-2xl p-0 text-ice backdrop:bg-black/50"
        onClose={() => setPlayerId(undefined)}
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}>
        <div className="flex max-h-[84vh] flex-col">
          <header className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
            <h2 id="party-player-title" className="truncate text-lg font-semibold">
              {t.partyLootDetails.replace("{player}", inspected?.member.player_name ?? "")}
            </h2>
            <button type="button" aria-label={t.close} onClick={() => inspector.current?.close()}
              className="rounded-full p-1.5 hover:bg-white/10"><X size={16} /></button>
          </header>
          {inspected && <>
            <PlayerLoot member={inspected.member} language={language} />
            <dl className="space-y-1 border-t border-white/10 px-4 py-3 text-xs text-zinc-300">
              {inspected.member.direct_silver > 0 && (
                <div className="flex justify-between"><dt>{t.partyDirectSilver}</dt><dd>{fmt(inspected.member.direct_silver)}</dd></div>
              )}
              <div className="flex items-baseline justify-between gap-3">
                <dt>{t.partyLootTotal}</dt>
                <dd className="font-display text-xl font-semibold text-ice">{fmt(inspected.silver)}</dd>
              </div>
            </dl>
          </>}
        </div>
      </dialog>
      <section className="pandora-glass my-4 flex shrink-0 flex-wrap items-center gap-4 rounded-2xl px-5 py-3.5 tabular-nums">
        <dl className="grid min-w-0 flex-[1_1_37rem] grid-cols-[1fr_1fr_minmax(19rem,1.4fr)] items-center divide-x divide-white/[0.08] [&>div]:px-[clamp(10px,1.4vw,28px)] [&>div:first-child]:pl-1">
          <div>
            <dt className={label}>
              <Coins size={15} />
              {es ? "Botín total del grupo" : "Total party loot"}
            </dt>
            <dd className={figure + " text-ice"}>{fmt(silver)}</dd>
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
        {onSplit && <button type="button" className="pandora-press text-[13px] font-medium text-zinc-300 hover:text-white"
          onClick={() => onSplit(true)}>{TEXT[language].officerReview}</button>}
        {onSplit && <button
          type="button"
          onClick={() => onSplit(false)}
          className="relative pandora-press border border-white/[0.16] bg-white/[0.10] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] hover:border-white/35 hover:bg-white/[0.14] hover:text-zinc-50 font-semibold inline-flex h-11 shrink-0 items-center gap-2 rounded-lg px-5 2xl:px-6"
        >
          <Coins size={17} />
          {es ? "Repartir Loot" : "Split loot"}
        </button>}
      </section>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,55fr)_minmax(0,45fr)]">
        <section className={panel}>
          <div className={header}>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className={title}>{es ? "Rendimiento" : "Performance"}</h2>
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
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold motion-safe:transition-colors ${
                        active
                          ? "border-white/35 bg-white/10 text-zinc-50"
                          : "border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:border-white/[0.18] hover:text-white"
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
                  className="relative pandora-press pandora-sunlight-hover rounded-full px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-zinc-50 aria-pressed:text-zinc-50 2xl:px-3.5"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <ol className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-3 2xl:p-3.5">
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
                    quantity,
                    resolvedWeapon,
                    weaponLabel,
                    role,
                  },
                  i,
                ) => {
                  const roleMeta = ROLE_STYLES[role];
                  const leader = i === 0 && first > 0 && value > 0;
                  const pct = (fraction(value, total) * 100).toFixed(1);
                  const ratio = fraction(value, first);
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
                  const secondaryText = mode === "silver"
                    ? lootBreakdown
                    : fmt(perSecond(value, elapsedMs)) + (mode === "damage_taken" ? " " + TEXT[language].partyPerSecond : mode === "damage" ? " DPS" : " HPS");

                  const id = member.player_id ?? member.player_name;
                  return (
                    <li key={id} className="shrink-0 rounded-xl border border-white/[0.06] bg-white/[0.035]">
                      <button type="button" aria-haspopup="dialog"
                        title={t.partyLootDetails.replace("{player}", member.player_name)}
                        onClick={() => {
                          setPlayerId(id);
                          inspector.current?.showModal();
                        }}
                        className="relative flex min-h-[58px] w-full items-center gap-2.5 overflow-hidden rounded-xl py-2 pr-3.5 pl-2.5 text-left hover:bg-white/[0.06]"
                      >
                        {/* Full-width translucent role-colored contribution bar */}
                        <span
                          aria-hidden
                          className="absolute inset-0 origin-left motion-safe:transition-transform motion-safe:duration-[420ms] motion-safe:ease-[var(--wl-ease)]"
                          style={{
                            transform: `scaleX(${ratio})`,
                            background: roleMeta.color + "24",
                          }}
                        />
                        {/* Subtle role-colored bottom edge line */}
                        <span
                          aria-hidden
                          className="absolute inset-x-0 bottom-0 h-[2px] origin-left opacity-80 motion-safe:transition-transform motion-safe:duration-[420ms] motion-safe:ease-[var(--wl-ease)]"
                          style={{
                            transform: `scaleX(${ratio})`,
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
                          className="relative shrink-0 border-white/[0.12] bg-black/25"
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
                              className="inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-semibold text-zinc-100"
                              style={{ borderColor: roleMeta.color + "66", backgroundColor: roleMeta.color + "30" }}
                            >
                              {es ? roleMeta.es : roleMeta.en}
                            </span>
                          </span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-zinc-300">
                            {weaponLabel && (
                              <span className="truncate font-medium text-zinc-200">
                                {weaponLabel}
                              </span>
                            )}
                            {weaponLabel && (
                              <span className="text-zinc-500">·</span>
                            )}
                            <span className="text-zinc-300" title={secondaryText}>
                              {secondaryText}
                            </span>
                          </span>
                        </span>

                        <span className="relative shrink-0 text-right">
                          <strong
                            className="font-display block text-[15.5px] leading-tight font-bold 2xl:text-[17px]"
                            style={{
                              color: mode === "silver" ? "var(--color-ice)" : value > 0 ? roleMeta.color : "#94A3B8",
                            }}
                          >
                            {fmt(value)}
                          </strong>
                          <span className="text-[11px] font-medium text-zinc-300">
                            {es ? pct.replace(".", ",") : pct}%
                          </span>
                        </span>
                        <ChevronRight size={14} className="relative shrink-0" />
                      </button>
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
                  ? ["Daño total", "Curación total", TEXT.es.partyTakenTotal, "Botín total"][selected]
                  : ["Total damage", "Total healing", TEXT.en.partyTakenTotal, "Total loot"][selected]}
              </span>
              <strong className="font-display text-base text-ice">
                {fmt(total)}
              </strong>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                aria-live="polite"
                disabled={partyDamageTotal <= 0}
                onClick={() => void handleCopyPartyMetric("damage")}
                className={`pandora-press inline-flex h-7.5 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
                  copiedDamage
                    ? "border-white/40 bg-white/10 text-zinc-50"
                    : "border-white/[0.10] bg-white/[0.05] text-zinc-200 hover:border-white/[0.20] hover:bg-white/[0.10] hover:text-white"
                }`}
              >
                {copiedDamage ? (
                  <>
                    <Check size={12.5} className="shrink-0 text-zinc-50" />
                    <span>{es ? "Copiado" : "Copied"}</span>
                  </>
                ) : (
                  <>
                    <Copy size={12} className="shrink-0 text-zinc-300" />
                    <span>{es ? "Copiar Daño" : "Copy Damage"}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                aria-live="polite"
                disabled={partyHealingTotal <= 0}
                onClick={() => void handleCopyPartyMetric("healing")}
                className={`pandora-press inline-flex h-7.5 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
                  copiedHealing
                    ? "border-white/40 bg-white/10 text-zinc-50"
                    : "border-white/[0.10] bg-white/[0.05] text-zinc-200 hover:border-white/[0.20] hover:bg-white/[0.10] hover:text-white"
                }`}
              >
                {copiedHealing ? (
                  <>
                    <Check size={12.5} className="shrink-0 text-zinc-50" />
                    <span>{es ? "Copiado" : "Copied"}</span>
                  </>
                ) : (
                  <>
                    <Copy size={12} className="shrink-0 text-zinc-300" />
                    <span>{es ? "Copiar Curación" : "Copy Healing"}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </section>

        <section className={panel}>
          <div className={header}>
            <h2 className={title}>{es ? "Botín en vivo" : "Live loot"}</h2>
            <span className={label}>
              <Activity size={15} />
              UTC
            </span>
          </div>
          <LootFeed language={language} items={rawFeed} />
        </section>
      </div>
    </>
  );
}

// observeParty preserves feed identity across combat-only updates.
const LootFeed = memo(function LootFeed({
  items,
  language,
}: { items: PartyLootFeedItem[]; language: Language }) {
  const es = language === "es";
  const fmt = (n: number) => formatSilver(n, language);
  const feed = items.filter(item => !isUnlockNotification(item.item_id));
  return !feed.length ? (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-zinc-400">
      <PackageOpen size={28} strokeWidth={1.5} />
      {es
        ? "Esperando el primer objeto del grupo"
        : "Waiting for the first party drop"}
    </div>
  ) : (
    <LootList items={feed} language={language}
      searchText={item => [item.name_es, item.name_en, item.item_id, item.player_name].join(" ")}
      className="min-h-0 flex-1 divide-y divide-white/[0.08] overflow-y-auto">
      {item => {
        const { icon, name } = liveLootDisplay(
          item.item_id,
          (es ? item.name_es : item.name_en) || item.item_name,
          es,
        );
        const time =
          item.timestamp.match(/\d{2}:\d{2}:\d{2}/)?.[0] ?? "—";
        return (
          <li
            key={item.id}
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
                  {name}
                </span>
                {item.tier > 0 && (
                  <span className="shrink-0 rounded border border-white/[0.12] bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-zinc-200">
                    T{item.tier}
                    {item.enchantment > 0 && `.${item.enchantment}`}
                  </span>
                )}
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
              <div className="font-display text-[15px] font-semibold text-white">
                {fmt(item.total_price)}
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
