import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Swords, Users, X } from "lucide-react";
import { formatHumanTimestamp, formatSilver } from "../lib/i18n";
import { api } from "../lib/tauri";
import { fallbackShortWeaponName, weaponFamilyKey } from "../lib/weapons";
import type {
  AlbionServer,
  BattleDetail,
  BattleKillDetail,
  BattleNotableKill,
  BattleWeapon,
  Language,
} from "../types/pandora";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { formatGuildAlliance, LoadoutPanel } from "./LoadoutPanel";

const roles = [
  [
    "Tanques",
    "Tanks",
    /MACE|HAMMER|FLAIL|RAM_KEEPER|QUARTERSTAFF|IRONCLADEDSTAFF|DOUBLEBLADEDSTAFF|TWINSCYTHE|SHAPESHIFTER_SET3/,
  ],
  ["Sanadores", "Healers", /HOLYSTAFF|NATURESTAFF|DIVINESTAFF|WILDSTAFF/],
  [
    "DPS cuerpo a cuerpo",
    "Melee DPS",
    /SWORD|CLAYMORE|SCIMITAR|CLEAVER|AXE|HALBERD|SCYTHE|SPEAR|GLAIVE|HARPOON|TRIDENT|DAGGER|CLAWPAIR|RAPIER|DUALSICKLE|IRONGAUNTLETS|KNUCKLES|SHAPESHIFTER_(SET1|MORGANA)/,
  ],
  [
    "DPS a distancia",
    "Ranged DPS",
    /BOW|FIRESTAFF|INFERNOSTAFF|FIRE_RINGPAIR|FROSTSTAFF|GLACIALSTAFF|ICECRYSTAL|CURSEDSTAFF|DEMONICSTAFF|SKULLORB|SHAPESHIFTER_(HELL|AVALON)/,
  ],
  [
    "Soporte",
    "Support",
    /ARCANESTAFF|ENIGMATIC|ARCANE_RINGPAIR|ROCKSTAFF|COMBATSTAFF|ICEGAUNTLETS|SHAPESHIFTER_(SET2|KEEPER)/,
  ],
] as const;

function weaponRole(family: string) {
  if (/DUALMACE_AVALON|MAIN_CURSEDSTAFF_(UNDEAD|AVALON)/.test(family)) return 4;
  return roles.findIndex(([, , pattern]) => pattern.test(family));
}

function sideSamples(detail: BattleDetail, kills: BattleNotableKill[]) {
  // A repeated assist is still a single player. Prefer the latest known main hand.
  const observed = new Map<string, BattleWeapon>();
  for (const actor of detail.weapons ?? [])
    observed.set(actor.name.toLowerCase(), actor);
  for (const kill of [...kills].sort((a, b) => a.event_id - b.event_id)) {
    for (const actor of kill.weapons ?? [])
      observed.set(actor.name.toLowerCase(), actor);
  }
  return [detail.side_a, detail.side_b].flatMap((side) => {
    if (!side) return [];
    const buckets = roles.map(
      () => new Map<string, { count: number; example: BattleWeapon }>(),
    );
    let total = 0;
    for (const actor of observed.values()) {
      const guild = actor.guild?.toLowerCase();
      const alliance =
        actor.alliance ||
        detail.guilds.find((g) => g.guild_name.toLowerCase() === guild)
          ?.alliance_name;
      const matches = side.alliance_name
        ? alliance?.toLowerCase() === side.alliance_name.toLowerCase()
        : guild === side.primary_guild_name.toLowerCase();
      if (!matches) continue;
      const family = weaponFamilyKey(actor.weapon);
      const group = buckets[weaponRole(family)];
      if (!group) continue;
      const stat = group.get(family);
      if (stat) stat.count++;
      else group.set(family, { count: 1, example: actor });
      total++;
    }
    return total ? [{ side, buckets, total }] : [];
  });
}

export function BattleRoles({
  detail,
  kills,
  language,
}: {
  detail: BattleDetail;
  kills: BattleNotableKill[];
  language: Language;
}) {
  const es = language === "es";
  const samples = useMemo(() => sideSamples(detail, kills), [detail, kills]);
  if (!samples.length) return null;
  const colors = ["#889DAF", "#79A998", "#BD908A", "#A297BB", "#B6B7C0"];
  return (
    <section
      aria-label={es ? "Armas y roles por bando" : "Weapons and roles by side"}
      className="grid grid-cols-2 gap-6 px-1 text-xs 2xl:gap-10"
    >
      {samples.map(({ side, buckets, total }) => {
        const parts = buckets.flatMap((bucket, i) => {
          const ordered = [...bucket].sort((a, b) => b[1].count - a[1].count);
          if (!ordered.length) return [];
          const count = ordered.reduce((n, [, stat]) => n + stat.count, 0);
          const title =
            roles[i][es ? 0 : 1] +
            " ×" +
            count +
            " · " +
            ordered
              .map(
                ([family, stat]) =>
                  fallbackShortWeaponName(family, language) + " ×" + stat.count,
              )
              .join(" · ");
          return [{ count, title, i, ordered }];
        });
        const top = parts
          .flatMap((p) => p.ordered)
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, 4);
        return (
          <div key={side.label} className="min-w-0 space-y-2 py-1">
            <div className="flex items-center gap-2">
              <strong className="truncate text-[13px]">
                {side.alliance_name
                  ? "[" + side.alliance_name + "]"
                  : side.primary_guild_name}
              </strong>
              <span className="mr-auto shrink-0 rounded-md bg-[#16161A] px-2 py-1 text-zinc-300">
                {es ? "Muestra" : "Sample"} · {total}/{side.players}
              </span>
              {top.map(([family, { example, count }]) => (
                <span
                  key={family}
                  title={
                    fallbackShortWeaponName(family, language) + " ×" + count
                  }
                >
                  <AlbionItemIcon
                    itemId={example.weapon}
                    quality={example.quality}
                    size={32}
                    alt={fallbackShortWeaponName(family, language)}
                  />
                </span>
              ))}
            </div>
            <div className="flex h-2 gap-px overflow-hidden rounded-full">
              {parts.map(({ i, title, count }) => (
                <span
                  key={i}
                  className="wl-bar-smooth"
                  title={title}
                  aria-label={title}
                  style={{
                    width: (100 * count) / total + "%",
                    background: colors[i],
                  }}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-x-2 gap-y-1 text-[11px] text-zinc-300 2xl:gap-x-4 2xl:text-xs">
              {parts.map(({ i, title, count }) => (
                <span
                  key={i}
                  title={title}
                  className="inline-flex items-center gap-1"
                >
                  <span
                    className="size-1.5 rounded-full"
                    style={{ background: colors[i] }}
                  />
                  {i === 2
                    ? "Melee"
                    : i === 3
                      ? es
                        ? "Distancia"
                        : "Ranged"
                      : roles[i][es ? 0 : 1]}{" "}
                  {count}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </section>
  );
}

export function KillInspector({
  server,
  eventId,
  language,
  onClose,
}: {
  server: AlbionServer;
  eventId: number;
  language: Language;
  onClose: () => void;
}) {
  const es = language === "es";
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<BattleKillDetail>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    let active = true;
    setFailed(false);
    setDetail(undefined);
    api.fetchKillDetail(server, eventId).then(
      (result) => {
        if (active) setDetail(result);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [server, eventId, attempt]);
  const kill = detail?.summary;
  return (
    <dialog
      ref={dialog}
      aria-labelledby="inspector-title"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="wl-animate-card m-auto max-h-[calc(100vh-48px)] w-[852px] max-w-[calc(100vw-48px)] overflow-y-auto rounded-xl border border-white/[0.08] bg-[#111114] text-zinc-100 backdrop:bg-black/80"
    >
      <header className="flex items-center gap-3 border-b border-white/[0.08] px-5 py-4">
        <Swords size={19} className="text-zinc-400" />
        <h2 id="inspector-title" className="text-xl font-semibold">
          {es ? "Detalle de la baja" : "Kill details"}
        </h2>
        <span className="text-xs text-zinc-400">#{eventId}</span>
        <button
          type="button"
          className="ml-auto rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
          aria-label={es ? "Cerrar" : "Close"}
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      {failed ? (
        <div
          role="alert"
          className="flex min-h-[384px] flex-col items-center justify-center gap-4 text-zinc-400"
        >
          {es
            ? "Albion no ha enviado el equipo de esta baja."
            : "Albion did not return this kill’s equipment."}
          <button
            type="button"
            className="wl-btn-secondary flex items-center gap-2 rounded-lg px-4 py-2 text-xs"
            onClick={() => setAttempt((a) => a + 1)}
          >
            <RefreshCw size={14} />
            {es ? "Reintentar" : "Retry"}
          </button>
        </div>
      ) : !detail || !kill ? (
        <div
          role="status"
          className="wl-animate-fade min-h-[384px] p-6 text-zinc-400"
        >
          {es ? "Cargando equipo…" : "Loading gear…"}
          <div className="mt-7 grid grid-cols-2 gap-10">
            {[0, 1].map((n) => (
              <div key={n} className="grid grid-cols-5 gap-4">
                <div className="col-span-5 mb-2 h-6 w-40 rounded bg-white/[0.08]" />
                {Array.from({ length: 10 }, (_, i) => (
                  <div
                    key={i}
                    className="aspect-square rounded-md bg-white/[0.06]"
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="wl-animate-fade">
          <div className="flex items-center gap-6 border-b border-white/[0.08] bg-[#09090B] px-6 py-5 text-xs text-zinc-400">
            <div>
              {es ? "Fama de la baja" : "Kill fame"}
              <p className="font-display mt-1 text-[32px] leading-none font-semibold text-[#D4B475]">
                {formatSilver(kill.kill_fame, language)}
              </p>
            </div>
            <span className="ml-auto flex items-center gap-2">
              <Users size={15} />
              {kill.participants} {es ? "participantes" : "participants"}
            </span>
            <time>
              {formatHumanTimestamp(kill.timestamp, language).exactUtc}
            </time>
          </div>
          <div className="grid grid-cols-2 divide-x divide-white/[0.08] py-1">
            <LoadoutPanel
              roleLabel={es ? "Asesino" : "Killer"}
              outcomeTone="killer"
              isSelf={false}
              language={language}
              playerName={kill.killer_name}
              guildDisplay={formatGuildAlliance(
                kill.killer_guild,
                kill.killer_alliance,
              )}
              itemPower={kill.killer_ip}
              equipment={detail.killer_equipment}
            />
            <LoadoutPanel
              roleLabel={es ? "Víctima" : "Victim"}
              outcomeTone="victim"
              isSelf={false}
              language={language}
              playerName={kill.victim_name}
              guildDisplay={formatGuildAlliance(
                kill.victim_guild,
                kill.victim_alliance,
              )}
              itemPower={kill.victim_ip}
              equipment={detail.victim_equipment}
            />
          </div>
        </div>
      )}
    </dialog>
  );
}
