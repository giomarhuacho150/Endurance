import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Crown, RefreshCw, X } from "lucide-react";
import { formatCompactFame, formatHumanTimestamp } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AlbionServer,
  BattleDetail,
  BattleKillDetail,
  BattleSideSummary,
  Language,
} from "../types/endurance";
import { formatGuildAlliance, KillDuel } from "./LoadoutPanel";

// Render the same ranked side used by the selected battle and its POV search.
export function BattleGuildHeading({ side, opposing }: { side: BattleSideSummary; opposing: boolean }) {
  return (
    <h2 className={`min-w-0 ${opposing ? "text-right" : ""}`} title={side.primary_guild_name}>
      {side.alliance_name && (
        <span className="block truncate text-xs font-medium text-zinc-400">[{side.alliance_name}]</span>
      )}
      <span className={`font-display block truncate text-2xl xl:text-3xl ${opposing ? "font-semibold text-crimson" : "font-bold text-sapphire"}`}>
        {side.primary_guild_name}
      </span>
    </h2>
  );
}

export function BattleMvp({ detail, language }: { detail: BattleDetail; language: Language }) {
  const es = language === "es";
  const player = detail.top_killers[0]?.kills
    ? detail.top_killers[0]
    : detail.top_fame[0];
  if (!player) return null;
  const guild = [player.alliance_name && `[${player.alliance_name}]`, player.guild_name]
    .filter(Boolean).join(" ");
  return (
    <aside className="ml-auto flex max-w-full items-center gap-2.5 rounded-xl border border-white/[0.12] bg-white/[0.06] px-3 py-2 text-xs text-zinc-300">
      <Crown size={17} className="shrink-0 text-sapphire" />
      <div className="min-w-0">
        <h3 className="font-medium">{es ? "MVP de la batalla" : "Battle MVP"}</h3>
        <div className="selectable-text font-display max-w-40 truncate text-base font-semibold text-sapphire"
          title={[player.name, guild].filter(Boolean).join(" · ")}>
          {player.name}
        </div>
      </div>
      <div className="space-y-1 border-l border-white/10 pl-2.5 text-right whitespace-nowrap">
        <div><strong className="text-white">{player.kills}</strong> {es ? "bajas" : "kills"}</div>
        <div><strong className="text-white">{formatCompactFame(player.kill_fame)}</strong> {es ? "fama" : "fame"}</div>
      </div>
    </aside>
  );
}

export function KillInspector({
  server,
  eventId,
  language,
  playerName,
  onClose,
}: {
  server: AlbionServer;
  eventId: number;
  language: Language;
  playerName?: string | null;
  onClose: () => void;
}) {
  const es = language === "es";
  const dialog = useRef<HTMLDialogElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState<BattleKillDetail>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => {
    const node = dialog.current!;
    const previous = document.activeElement;
    node.showModal();
    shellRef.current?.focus({ preventScroll: true });
    return () => {
      node.close();
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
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
  const isPlayerDeath = Boolean(
    playerName &&
      kill &&
      kill.victim_name.trim().toLowerCase() === playerName.trim().toLowerCase(),
  );
  const outcome: "kill" | "death" = isPlayerDeath ? "death" : "kill";
  return (
    <dialog
      ref={dialog}
      aria-labelledby="inspector-title"
      onCancel={onClose}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="endurance-modal-dialog fixed inset-0 m-0 flex h-screen max-h-none w-screen max-w-none items-center justify-center border-0 bg-transparent p-4 text-zinc-100 tabular-nums"
    >
      <div
        aria-hidden="true"
        className="endurance-modal-scrim pointer-events-none fixed inset-0"
      />
      <div
        ref={shellRef}
        tabIndex={-1}
        data-modal-shell=""
        className="endurance-obsidian-shell endurance-duel relative z-10 flex max-h-[calc(100vh-40px)] w-[928px] max-w-[calc(100vw-48px)] flex-col overflow-hidden rounded-2xl focus:outline-none"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-white/[0.10] bg-white/[0.025] px-5 py-3.5">
          <img
            src={
              isPlayerDeath
                ? "/assets/icons/albion/CURSOR_execute_crystal.png"
                : "/assets/icons/albion/icon_module_attack.png"
            }
            alt=""
            width={24}
            height={24}
            draggable={false}
            className="size-6 shrink-0 object-contain"
          />
          <h2 id="inspector-title" className="text-xl font-semibold tracking-[-0.02em] text-white">
            {isPlayerDeath
              ? es
                ? "Detalle de la muerte"
                : "Death details"
              : es
                ? "Detalle de la baja"
                : "Kill details"}
          </h2>
          {kill && (
            <time className="text-xs text-zinc-300">
              {formatHumanTimestamp(kill.timestamp, language).exactUtc}
            </time>
          )}
          <button
            type="button"
            className="endurance-sunlight-hover relative ml-auto rounded-md p-1.5 text-slate-200 hover:text-ice"
            aria-label={es ? "Cerrar" : "Close"}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
          {failed ? (
            <div
              role="alert"
              className="flex min-h-[384px] flex-col items-center justify-center gap-4 text-zinc-300"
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
              className="wl-animate-fade min-h-[384px] p-6 text-zinc-300"
            >
              {es ? "Cargando equipo…" : "Loading gear…"}
            </div>
          ) : (
            <KillDuel
              key={eventId}
              language={language}
              outcome={outcome}
              killer={{
                name: kill.killer_name,
                guild: formatGuildAlliance(kill.killer_guild, kill.killer_alliance),
                ip: kill.killer_ip,
                equipment: detail.killer_equipment,
              }}
              victim={{
                name: kill.victim_name,
                guild: formatGuildAlliance(kill.victim_guild, kill.victim_alliance),
                ip: kill.victim_ip,
                equipment: detail.victim_equipment,
              }}
              fame={kill.kill_fame}
              participants={kill.participants}
              groupMembers={detail.group_members}
              reportedParticipants={kill.reported_participants}
              assists={detail.assists}
              inventory={detail.victim_inventory}
              defaultContributorsCollapsed
            />
          )}
        </div>
      </div>
    </dialog>
  );
}
