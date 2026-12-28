import { useState } from "react";
import {
  Backpack,
  ChevronDown,
  HeartPulse,
  Shield,
  Sword,
  Swords,
  Users,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import {
  parseEnchantmentFromItemId,
  parseItemTier,
  stripEnchantmentFromItemId,
} from "../lib/albionItems";
import { api } from "../lib/tauri";
import { formatSilver } from "../lib/i18n";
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
  "#426EA7",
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
  const [name, setName] = useState("");
  const id = slot?.Type ?? "";
  const tier = parseItemTier(id);
  const enchantment = parseEnchantmentFromItemId(id);
  const level = tier ? "T" + tier + (enchantment ? "." + enchantment : "") : "";
  async function resolve() {
    if (!id || name) return;
    const item = await api
      .lookupCatalogItem(stripEnchantmentFromItemId(id))
      .catch(() => null);
    if (item) setName(language === "es" ? item.name_es : item.name_en);
  }
  return (
    <div
      tabIndex={id ? 0 : undefined}
      onFocus={resolve}
      onMouseEnter={resolve}
      className="wl-animate-card gear-slot"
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
            size={58}
            alt={name || label}
            className="!border-0 !bg-transparent"
          />
          {slot && slot.Count > 1 && (
            <span className="gear-quantity">×{slot.Count}</span>
          )}
        </>
      ) : (
        <span className="text-[10px] text-zinc-500">{label}</span>
      )}
      <span role="tooltip" className="gear-tip">
        {name || label} {level && " · " + level}
      </span>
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
      <div className={killer ? "text-[#52B788]" : "text-[#D9535F]"}>
        <span className="text-xs font-semibold">
          {killer ? (es ? "Asesino" : "Killer") : es ? "Víctima" : "Victim"}
        </span>
      </div>
      <h3 className="truncate text-[22px] font-bold" title={player.name}>
        {player.name}
      </h3>
      <p
        className="mb-3 h-5 truncate text-xs text-zinc-400"
        title={player.guild ?? undefined}
      >
        {player.guild}
      </p>
      <div className="relative mx-auto grid w-fit grid-cols-3 gap-x-4 gap-y-3">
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
}: {
  killer: DuelPlayer;
  assists: KillAssist[];
  group: KillGroupMember[];
  language: Language;
}) {
  const members = group.filter((member) => member.name?.trim());
  const [panel, setPanel] = useState<"assists" | "group" | null>(
    assists.length ? "assists" : members.length ? "group" : null,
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
                      className="flex items-center justify-end gap-1"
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
}) {
  const es = language === "es";
  const groupSize =
    participants > Math.max(1, reportedParticipants)
      ? participants
      : groupMembers.length;
  const both = killer.ip > 0 && victim.ip > 0;
  const count = inventory.reduce((total, row) => total + row.count, 0);
  return (
    <div className="wl-animate-fade tabular-nums">
      <div className="duel-grid">
        <PaperDoll killer player={killer} language={language} />
        <div className="flex flex-col justify-center border-x border-white/[0.08] bg-canvas/60 px-3 py-4 text-center 2xl:px-5">
          <Swords size={19} className="mx-auto mb-2 text-zinc-400" />
          <span className="text-xs text-zinc-400">
            {es ? "Fama de baja" : "Kill fame"}
          </span>
          <strong className="font-display text-[32px] leading-tight font-bold text-[#D4B475]">
            {formatSilver(fame, language)}
          </strong>
          {(killer.ip > 0 || victim.ip > 0) && (
            <div className="my-3 rounded-md bg-elevated px-3 py-2">
              <div className="font-display flex items-center justify-between text-base font-semibold">
                <span>{killer.ip || "—"} IP</span>
                <span className="text-xs text-zinc-500">vs</span>
                <span>{victim.ip || "—"} IP</span>
              </div>
              {both && (
                <div className="mt-1.5 flex h-[3px] gap-0.5">
                  <span className="bg-[#52B788]" style={{ flex: killer.ip }} />
                  <span className="bg-[#D9535F]" style={{ flex: victim.ip }} />
                </div>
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
            />
          )}
        </div>
        <PaperDoll killer={false} player={victim} language={language} />
      </div>
      <div className="flex items-center justify-end gap-4 border-t border-white/[0.08] bg-inset px-5 py-3">
        <div className="mr-auto shrink-0">
          <h4 className="flex items-center gap-2 text-[13px] font-semibold">
            <Backpack size={16} />
            {es ? "Inventario de la víctima" : "Victim inventory"}
          </h4>
          {count > 0 && (
            <p className="mt-1 text-xs text-zinc-400">
              {count}{" "}
              {es
                ? count === 1
                  ? "objeto"
                  : "objetos"
                : count === 1
                  ? "item"
                  : "items"}
            </p>
          )}
        </div>
        {inventory.length === 0 ? (
          <span className="text-xs text-zinc-400">
            {es ? "Inventario vacío" : "Empty inventory"}
          </span>
        ) : (
          <div className="flex max-h-28 flex-wrap justify-end gap-2 overflow-y-auto">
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
    </div>
  );
}
