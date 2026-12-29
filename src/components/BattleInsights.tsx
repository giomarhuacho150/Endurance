import { useEffect, useRef, useState } from "react";
import { Crown, RefreshCw, Swords, X } from "lucide-react";
import { formatCompactFame, formatHumanTimestamp } from "../lib/i18n";
import { api } from "../lib/tauri";
import type {
  AlbionServer,
  BattleDetail,
  BattleKillDetail,
  Language,
} from "../types/pandora";
import { formatGuildAlliance, KillDuel } from "./LoadoutPanel";

export function BattleMvp({ detail, language }: { detail: BattleDetail; language: Language }) {
  const es = language === "es";
  const player = detail.top_killers[0]?.kills
    ? detail.top_killers[0]
    : detail.top_fame[0];
  if (!player) return null;
  const guild = [player.alliance_name && `[${player.alliance_name}]`, player.guild_name]
    .filter(Boolean).join(" ");
  return (
    <aside className="ml-auto flex max-w-full items-center gap-2.5 rounded-xl bg-white/[0.07] px-3 py-2 text-xs text-zinc-300">
      <Crown size={17} className="shrink-0 text-white" />
      <div className="min-w-0">
        <h3 className="font-medium">{es ? "MVP de la batalla" : "Battle MVP"}</h3>
        <div className="selectable-text font-display max-w-40 truncate text-base font-semibold text-white"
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
      className="wl-animate-card m-auto tabular-nums max-h-[calc(100vh-48px)] w-[928px] max-w-[calc(100vw-48px)] overflow-y-auto rounded-xl border border-white/[0.08] bg-surface text-zinc-100 backdrop:bg-black/80"
    >
      <header className="flex items-center gap-3 border-b border-white/[0.08] px-5 py-4">
        <Swords size={19} className="text-zinc-400" />
        <h2 id="inspector-title" className="text-xl font-semibold tracking-[-0.02em]">
          {es ? "Detalle de la baja" : "Kill details"}
        </h2>
        {kill && (
          <time className="text-xs text-zinc-400">
            {formatHumanTimestamp(kill.timestamp, language).exactUtc}
          </time>
        )}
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
        </div>
      ) : (
        <KillDuel
          key={eventId}
          language={language}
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
        />
      )}
    </dialog>
  );
}
