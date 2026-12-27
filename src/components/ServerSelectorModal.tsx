import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { User, X } from "lucide-react";
import type {
  AlbionServer,
  AllServersStatusResponse,
  Language,
  RegionPlayerSession,
} from "../types/pandora";

interface ServerSelectorModalProps {
  open: boolean;
  language: Language;
  activeServer: AlbionServer;
  serverStatuses?: AllServersStatusResponse | null;
  regionSessions?: Record<string, RegionPlayerSession>;
  onSelectServer: (server: AlbionServer) => void;
  onClose: () => void;
}

interface ServerPanelMeta {
  id: AlbionServer;
  titleEs: string;
  titleEn: string;
  artwork: string;
  clipClass: string;
  objectPosition: string;
}

const SERVER_PANELS: readonly ServerPanelMeta[] = [
  {
    id: "americas",
    titleEs: "América",
    titleEn: "Americas",
    artwork: "/assets/server-americas.jpg",
    clipClass: "riot-panel-left",
    objectPosition: "object-[38%_center]",
  },
  {
    id: "europe",
    titleEs: "Europa",
    titleEn: "Europe",
    artwork: "/assets/server-europe.jpg",
    clipClass: "riot-panel-center",
    objectPosition: "object-[52%_center]",
  },
  {
    id: "asia",
    titleEs: "Asia",
    titleEn: "Asia",
    artwork: "/assets/server-asia.jpg",
    clipClass: "riot-panel-right",
    objectPosition: "object-[46%_center]",
  },
];

export function serverArtworkPath(server: AlbionServer): string {
  return (
    SERVER_PANELS.find((p) => p.id === server)?.artwork ??
    "/assets/server-americas.jpg"
  );
}

export function ServerSelectorModal({
  open,
  language,
  activeServer,
  serverStatuses,
  regionSessions = {},
  onSelectServer,
  onClose,
}: ServerSelectorModalProps) {
  const isEs = language === "es";
  const [hovered, setHovered] = useState<AlbionServer | null>(null);

  useEffect(() => {
    if (!open) return;
    setHovered(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="wl-animate-fade fixed inset-0 z-50 flex flex-col bg-[#070A10]/96 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label={isEs ? "Seleccionar servidor" : "Select server"}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Slim Clean Top Bar */}
      <div className="relative z-20 flex items-center justify-between px-5 py-3.5 sm:px-7">
        <h2 className="text-[16px] font-semibold tracking-tight text-zinc-100">
          {isEs ? "Seleccionar servidor" : "Select region"}
        </h2>

        <button
          type="button"
          onClick={onClose}
          className="wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-[12px]"
        >
          <span className="code-mono text-[11px] text-zinc-400">ESC</span>
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Full-Bleed 3-Panel Slanted Artwork Showcase */}
      <div className="relative flex flex-1 overflow-hidden px-2 pb-2 sm:px-3 sm:pb-3">
        <div className="relative z-10 flex h-full w-full flex-col gap-2 md:flex-row md:gap-0">
          {SERVER_PANELS.map((panel, idx) => {
            const isActive = activeServer === panel.id;
            const isHovered = hovered === panel.id;
            const someOtherHovered = hovered !== null && hovered !== panel.id;
            const linkedSession = regionSessions[panel.id] ?? null;
            const regionStatus = serverStatuses?.[panel.id] ?? null;
            const isOnline = regionStatus?.status === "online";
            const isMaintenance = regionStatus?.status === "maintenance";

            return (
              <button
                key={panel.id}
                type="button"
                onMouseEnter={() => setHovered(panel.id)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(panel.id)}
                onBlur={() => setHovered(null)}
                onClick={() => {
                  onSelectServer(panel.id);
                  onClose();
                }}
                style={{
                  flexGrow: isHovered ? 1.42 : someOtherHovered ? 0.86 : 1,
                }}
                className={`group relative flex-1 basis-0 overflow-hidden text-left transition-[flex-grow,filter,transform] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] focus:outline-none ${panel.clipClass} ${
                  idx > 0 ? "md:-ml-[3.2%]" : ""
                } ${isHovered ? "z-20" : isActive ? "z-10" : "z-0"}`}
              >
                {/* Full-bleed region artwork */}
                <img
                  src={panel.artwork}
                  alt={isEs ? panel.titleEs : panel.titleEn}
                  draggable={false}
                  className={`absolute inset-0 h-full w-full object-cover transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${panel.objectPosition} ${
                    isHovered
                      ? "scale-[1.06] brightness-[1.08] saturate-[1.15]"
                      : someOtherHovered
                        ? "scale-100 brightness-[0.44] saturate-[0.65]"
                        : isActive
                          ? "scale-[1.02] brightness-[0.82] saturate-[1.05]"
                          : "scale-100 brightness-[0.62] saturate-[0.82]"
                  }`}
                />

                {/* Clean obsidian vignette */}
                <div
                  aria-hidden="true"
                  className={`absolute inset-0 transition-opacity duration-500 ${
                    isHovered ? "opacity-70" : "opacity-92"
                  }`}
                  style={{
                    background:
                      "linear-gradient(180deg, rgba(11,14,20,0.45) 0%, rgba(11,14,20,0.08) 42%, rgba(11,14,20,0.48) 72%, rgba(11,14,20,0.92) 100%)",
                  }}
                />

                {/* Subtle neutral perimeter border */}
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-0 border-y transition-colors duration-300 ${
                    isHovered || isActive
                      ? "border-white/25"
                      : "border-white/[0.08]"
                  }`}
                />

                {/* Minimal Panel Content */}
                <div className="relative z-10 flex h-full flex-col justify-end p-8 md:px-14 md:py-12">
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {isActive && (
                        <div className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-[#0B0E14]/75 px-2.5 py-0.5 text-[12px] font-medium text-zinc-100 backdrop-blur-sm">
                          <span>{isEs ? "Activo" : "Active"}</span>
                        </div>
                      )}

                      {(isOnline || isMaintenance) && (
                        <div
                          title={regionStatus?.message || undefined}
                          className={`inline-flex items-center gap-1.5 rounded-full border bg-[#0B0E14]/75 px-2.5 py-0.5 text-[12px] font-medium backdrop-blur-sm ${
                            isOnline
                              ? "border-emerald-400/35 text-emerald-300"
                              : "border-amber-400/40 text-amber-300"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              isOnline ? "bg-emerald-400" : "bg-amber-400"
                            }`}
                          />
                          <span>
                            {isOnline
                              ? isEs
                                ? "En línea"
                                : "Online"
                              : isEs
                                ? "Mantenimiento"
                                : "Maintenance"}
                          </span>
                        </div>
                      )}
                    </div>

                    <h3
                      className={`text-[34px] font-bold leading-none tracking-tight transition-colors duration-300 md:text-[44px] ${
                        isHovered || isActive
                          ? "text-white drop-shadow-[0_4px_20px_rgba(0,0,0,0.85)]"
                          : "text-zinc-200"
                      }`}
                    >
                      {isEs ? panel.titleEs : panel.titleEn}
                    </h3>

                    {linkedSession && (
                      <div className="inline-flex items-center gap-2 rounded-lg border border-white/[0.12] bg-[#0B0E14]/75 px-3 py-1.5 text-[13px] text-zinc-100 backdrop-blur-sm">
                        <User className="h-3.5 w-3.5 text-zinc-400" />
                        <span className="font-medium">
                          {linkedSession.player_name}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
