import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAnchoredLayer } from "../lib/useAnchoredLayer";
import {
  ChevronDown,
  HeartPulse,
  Shield,
  Sword,
  Users,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import {
  parseEnchantmentFromItemId,
  parseItemTier,
  stripEnchantmentFromItemId,
} from "../lib/albionItems";
import { api } from "../lib/tauri";
import { compareItemPower } from "../lib/combatMath";
import { formatSilver, TEXT } from "../lib/i18n";
import type {
  EquipmentSlot,
  KillboardEquipment,
  Language,
  KillAssist,
  KillGroupMember,
  VictimInventoryItem,
} from "../types/pandora";

const borders = [
  "rgba(255,255,255,0.08)",
  "#458865",
  "#8795b2",
  "#9467BB",
  "#C57C51",
];
const slots: readonly [keyof KillboardEquipment, string, string][] = [
  ["Bag", "Bolsa", "Bag"],
  ["Head", "Casco", "Helmet"],
  ["Cape", "Capa", "Cape"],
  ["MainHand", "Arma", "Weapon"],
  ["Armor", "Pecho", "Armor"],
  ["OffHand", "Secundaria", "Off-hand"],
  ["Food", "Comida", "Food"],
  ["Shoes", "Botas", "Boots"],
  ["Potion", "Poción", "Potion"],
  ["Mount", "Montura", "Mount"],
];

export function formatGuildAlliance(
  guild?: string | null,
  alliance?: string | null,
): string | null {
  const g = guild?.trim() ?? "";
  const a = alliance?.trim() ?? "";
  return [a && `[${a}]`, g].filter(Boolean).join(" ") || null;
}

function GearSlot({
  slot,
  label,
  index,
  language,
}: {
  slot?: EquipmentSlot | null;
  label: string;
  index: number;
  language: Language;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [resolved, setResolved] = useState<{id: string; language: Language; name: string}>();
  const anchor = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLSpanElement>(null);
  const tipId = useId();
  const id = slot?.Type ?? "";
  const tier = parseItemTier(id);
  const enchantment = parseEnchantmentFromItemId(id);
  const level = tier ? "T" + tier + (enchantment ? "." + enchantment : "") : "";
  const open = !!id && (hovered || focused);
  const name = resolved?.id === id && resolved.language === language ? resolved.name : "";
  useAnchoredLayer(open, anchor, tooltip, "tip");
  useEffect(() => {
    if (!open || name) return;
    let active = true;
    void api.lookupCatalogItem(stripEnchantmentFromItemId(id)).then((item) => {
      if (active && item) setResolved({ id, language, name: language === "es" ? item.name_es : item.name_en });
    }).catch(() => {});
    return () => { active = false; };
  }, [open, name, id, language]);
  return (
    <div
      ref={anchor}
      aria-describedby={open ? tipId : undefined}
      tabIndex={id ? 0 : undefined}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          event.preventDefault();
          setFocused(false);
          setHovered(false);
        }
      }}
      className="wl-animate-card gear-slot aspect-square h-auto! w-full! min-w-0 grid-cols-1 grid-rows-1"
      style={{
        borderColor: borders[enchantment],
        animationDelay: index * 14 + "ms",
      }}
    >
      {id ? (
        <>
          <AlbionItemIcon
            itemId={id}
            quality={slot?.Quality}
            size={90}
            alt={name || label}
            hideTitle
            className="size-full! border-0! bg-transparent!"
          />
          {slot && slot.Count > 1 && (
            <span className="gear-quantity">×{slot.Count}</span>
          )}
        </>
      ) : (
        <span className="text-[10px] text-zinc-500">{label}</span>
      )}
      {open && createPortal(
        <span ref={tooltip} id={tipId} popover="manual" role="tooltip" className="gear-tip">
          {name || label} {level && " · " + level}
        </span>,
        anchor.current?.closest("dialog") ?? document.body,
      )}
    </div>
  );
}

interface DuelPlayer {
  name: string;
  guild: string | null;
  ip: number;
  equipment?: KillboardEquipment;
}

function PaperDoll({
  player,
  killer,
  language,
}: {
  player: DuelPlayer;
  killer: boolean;
  language: Language;
}) {
  const es = language === "es";
  return (
    <div className="min-w-0 px-2 py-6 text-center">
      <div className={killer ? "text-champagne" : "text-crimson"}>
        <span className="text-xs font-semibold">
          {killer ? (es ? "Asesino" : "Killer") : es ? "Víctima" : "Victim"}
        </span>
      </div>
      <h3
        className="font-display truncate text-xl font-bold tracking-[-0.02em] xl:text-2xl 2xl:text-[28px]"
        title={player.name}
      >
        {player.name}
      </h3>
      <p
        className="mb-3 h-5 truncate text-xs text-zinc-400"
        title={player.guild ?? undefined}
      >
        {player.guild}
      </p>
      <div className="relative mx-auto grid w-full max-w-[316px] grid-cols-3 gap-3 xl:gap-4 2xl:max-w-[340px] 2xl:gap-5">
        <svg
          aria-hidden="true"
          viewBox="0 0 250 270"
          className="pointer-events-none absolute top-0 left-1/2 h-full -translate-x-1/2 overflow-visible"
        >
          <path
            fill="#ffffff06"
            stroke="#ffffff16"
            d="M125 5l23 9 5 19-9 21 9 6 36 4 22 17-6 28 15 34-13 22-18-9-13-34-18 17 11 35-6 41 12 35-24 8-18-44-8-35-8 35-18 44-24-8 12-35-6-41 11-35-18-17-13 34-18 9-13-22 15-34-6-28 22-17 36-4 9-6-9-21 5-19Z"
          />
          <path
            stroke="#ffffff18"
            fill="none"
            d="M28 103l45-24 52 21 52-21 45 24M72 112l53 27 53-27M99 164l26 10 26-10"
          />
        </svg>
        {slots.map(([key, spanish, english], index) => (
          <GearSlot
            key={key + language + (player.equipment?.[key]?.Type ?? "")}
            index={index}
            label={es ? spanish : english}
            slot={player.equipment?.[key]}
            language={language}
          />
        ))}
      </div>
    </div>
  );
}

function Contributors({
  killer,
  assists,
  group,
  language,
  defaultCollapsed = false,
}: {
  killer: DuelPlayer;
  assists: KillAssist[];
  group: KillGroupMember[];
  language: Language;
  defaultCollapsed?: boolean;
}) {
  const members = group.filter((member) => member.name?.trim());
  const [panel, setPanel] = useState<"assists" | "group" | null>(
    defaultCollapsed
      ? null
      : assists.length
        ? "assists"
        : members.length
          ? "group"
          : null,
  );
  const es = language === "es";
  if (!assists.length && !members.length)
    return (
      <p className="mt-4 text-xs text-zinc-400">
        {es ? "Sin asistentes registrados" : "No assists recorded"}
      </p>
    );
  const pct = (n: number) =>
    n.toLocaleString(es ? "es-ES" : "en-US", { maximumFractionDigits: 1 }) +
    "%";
  const toggle = (id: "group" | "assists", label: string, count: number) =>
    count > 0 && (
      <button
        type="button"
        aria-expanded={panel === id}
        onClick={() => setPanel(panel === id ? null : id)}
        className="flex items-center gap-1 py-2 text-xs font-semibold text-zinc-400 hover:text-white aria-expanded:text-zinc-100"
      >
        {label} · {count}
        <ChevronDown
          size={13}
          className="wl-slide"
          style={{ transform: panel === id ? "rotate(180deg)" : "none" }}
        />
      </button>
    );
  return (
    <div className="mt-3 border-t border-white/[0.08] text-left">
      <div className="flex items-center justify-between gap-1">
        {toggle("assists", es ? "Asistentes" : "Assists", assists.length)}
        {toggle("group", es ? "Grupo" : "Party", members.length)}
      </div>
      {panel === "group" && (
        <div className="wl-animate-fade">
          <div className="mb-1 flex justify-between pr-3 text-[11px] text-zinc-400">
            <span>{es ? "Jugador" : "Player"}</span>
            <span>{es ? "Participación" : "Role"}</span>
          </div>
          <div className="max-h-44 overflow-y-auto pr-3 text-xs">
            {members.map(({ name }, index) => {
              const isKiller = name === killer.name;
              const assist = assists.find((a) => a.name === name);
              const ip = isKiller ? killer.ip : assist?.ip;
              const role = isKiller
                ? es
                  ? "Baja"
                  : "Kill"
                : assist
                  ? es
                    ? "Asistencia"
                    : "Assist"
                  : es
                    ? "Miembro"
                    : "Member";
              return (
                <div key={index} className="flex justify-between gap-2 py-1">
                  <span className="truncate" title={name ?? undefined}>
                    {name}
                  </span>
                  <span className="shrink-0 text-zinc-400">
                    {role}
                    {ip && ip > 2 ? ` · ${ip} IP` : ""}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {panel === "assists" && (
        <div className="wl-animate-fade max-h-[168px] overflow-y-auto pr-2">
          {assists.map((a) => {
            const guild = formatGuildAlliance(a.guild, a.alliance);
            return (
              <div
                key={a.name}
                className="flex items-center gap-2 py-1 text-[11px]"
              >
                {a.weapon ? (
                  <AlbionItemIcon
                    itemId={a.weapon}
                    quality={a.quality}
                    size={34}
                    alt={a.name}
                  />
                ) : (
                  <Shield size={22} className="mx-1.5 text-zinc-500" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-1">
                    <strong className="truncate text-xs" title={a.name}>
                      {a.name}
                    </strong>
                    {a.ip > 0 && (
                      <span className="shrink-0 text-[10px] text-zinc-400">
                        {a.ip} IP
                      </span>
                    )}
                  </div>
                  {guild && (
                    <div title={guild} className="truncate text-zinc-400">
                      {guild}
                    </div>
                  )}
                </div>
                <div className="shrink-0 text-zinc-300">
                  {a.damage_pct != null && a.damage_pct > 0 && (
                    <div
                      className="flex items-center justify-end gap-1 text-champagne"
                      title={es ? "Daño" : "Damage"}
                    >
                      <Sword size={12} />
                      {pct(a.damage_pct)}
                    </div>
                  )}
                  {a.healing_pct != null && a.healing_pct > 0 && (
                    <div
                      className="flex items-center justify-end gap-1"
                      title={es ? "Curación" : "Healing"}
                    >
                      <HeartPulse size={12} />
                      {pct(a.healing_pct)}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {panel === "assists" &&
        assists.some((a) => a.damage_pct != null || a.healing_pct != null) && (
          <div className="mt-1 text-[10px] text-zinc-400">
            {es
              ? "% del daño y la curación registrados"
              : "% of reported damage and healing"}
          </div>
        )}
    </div>
  );
}

export function KillDuel({
  killer,
  victim,
  fame,
  participants,
  reportedParticipants = participants,
  groupMembers = [],
  assists = [],
  inventory = [],
  language,
  outcome = "kill",
  defaultContributorsCollapsed = false,
}: {
  killer: DuelPlayer;
  victim: DuelPlayer;
  fame: number;
  participants: number;
  reportedParticipants?: number;
  groupMembers?: KillGroupMember[];
  assists?: KillAssist[];
  inventory?: VictimInventoryItem[];
  language: Language;
  outcome?: "kill" | "death";
  defaultContributorsCollapsed?: boolean;
}) {
  const es = language === "es";
  const groupSize =
    participants > Math.max(1, reportedParticipants)
      ? participants
      : groupMembers.length;
  const t = TEXT[language];
  const comparison = compareItemPower(killer.ip, victim.ip);
  return (
    <div className="wl-animate-fade tabular-nums">
      <div className="duel-grid">
        <PaperDoll killer player={killer} language={language} />
        <div className="flex flex-col justify-center border-x border-white/[0.08] bg-canvas/60 px-3 py-4 text-center 2xl:px-5">
          {outcome === "death" ? (
            <img
              src="/assets/icons/albion/CURSOR_execute_crystal.png"
              alt=""
              width={30}
              height={30}
              draggable={false}
              className="mx-auto mb-2 size-[30px] shrink-0 object-contain grayscale"
            />
          ) : (
            <img
              src="/assets/icons/albion/icon_module_attack.png"
              alt=""
              width={32}
              height={32}
              draggable={false}
              className="mx-auto mb-2 size-8 shrink-0 object-contain grayscale"
            />
          )}
          <span className="text-xs text-zinc-400">
            {es ? "Fama de baja" : "Kill fame"}
          </span>
          <strong className="font-display text-[32px] leading-tight font-bold text-champagne">
            {formatSilver(fame, language)}
          </strong>
          {(killer.ip > 0 || victim.ip > 0) && (
            <div className="my-3 rounded-md bg-elevated px-3 py-2">
              <div className="font-display flex items-center justify-between text-base font-semibold">
                <span>{killer.ip || "—"} IP</span>
                <span className="text-xs text-zinc-500">vs</span>
                <span>{victim.ip || "—"} IP</span>
              </div>
              {comparison && (
                <>
                  <div className="mt-1.5 flex h-[3px] gap-0.5 overflow-hidden rounded-full">
                    <span className="bg-champagne" style={{ flex: killer.ip }} />
                    <span className="bg-crimson" style={{ flex: victim.ip }} />
                  </div>
                  <span title={t.ipDifference}
                    className={"mt-2 inline-flex rounded-full border px-3 py-1 text-xs font-semibold " +
                      (comparison.kind === "fair" ? "border-white/10 bg-white/5 text-ice"
                        : comparison.kind === "higher" ? "border-champagne/25 bg-champagne/10 text-champagne"
                        : "border-crimson/25 bg-crimson/10 text-crimson")}>
                    {comparison.kind === "fair" ? t.fairIp :
                      (comparison.delta > 0 ? "+" : "-") + Math.round(Math.abs(comparison.delta)) + " IP"}
                  </span>
                </>
              )}
            </div>
          )}
          <div className="flex items-center justify-center gap-2 text-xs font-semibold">
            <Users size={15} />
            {groupSize > 1
              ? `${groupSize} ${es ? "en grupo" : "in party"}`
              : `${participants} ${
                  es
                    ? participants === 1
                      ? "participante"
                      : "participantes"
                    : participants === 1
                      ? "participant"
                      : "participants"
                }`}
          </div>
          {groupSize > 1 &&
            reportedParticipants > 0 &&
            reportedParticipants !== groupSize && (
              <p className="mt-1 text-[11px] text-zinc-400">
                {reportedParticipants}{" "}
                {es
                  ? reportedParticipants === 1
                    ? "contribuidor"
                    : "contribuidores"
                  : reportedParticipants === 1
                    ? "contributor"
                    : "contributors"}
              </p>
            )}
          {(participants > 1 || groupSize > 1) && (
            <Contributors
              killer={killer}
              assists={assists}
              group={groupMembers}
              language={language}
              defaultCollapsed={defaultContributorsCollapsed}
            />
          )}
        </div>
        <PaperDoll killer={false} player={victim} language={language} />
      </div>
      {inventory.length > 0 && (
        <div role="group" aria-label={t.victimInventory}
          className="flex w-full flex-wrap items-center gap-2 border-t border-white/10 px-5 py-3">
          <span className="mr-2 text-xs font-medium text-zinc-300">{t.victimInventory}</span>
          {inventory.map((item) => {
            const name = (es ? item.name_es : item.name_en) || item.type_id;
            return (
              <div
                key={item.type_id + ":" + item.quality}
                className="relative"
                title={name + " ×" + item.count}
              >
                <AlbionItemIcon
                  itemId={item.type_id}
                  quality={item.quality}
                  size={48}
                  alt={name}
                />
                {item.count > 1 && (
                  <span className="gear-quantity">×{item.count}</span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
