import { useEffect } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, Monitor, ShieldCheck, X } from "lucide-react";
import { api } from "../lib/tauri";
import type { Language } from "../types/pandora";

export const GITHUB_REPO_URL = "https://github.com/giomarhuacho150/Pandora";

export type PandoraInfoDialogKind = "windows" | "privacy";

interface PandoraInfoDialogProps {
  kind: PandoraInfoDialogKind | null;
  language: Language;
  onClose: () => void;
  onOpenSettings?: () => void;
}

export function PandoraInfoDialog({
  kind,
  language,
  onClose,
  onOpenSettings,
}: PandoraInfoDialogProps) {
  const isEs = language === "es";

  useEffect(() => {
    if (!kind) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [kind, onClose]);

  if (!kind) return null;

  return createPortal(
    <div
      className="wl-animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="wl-animate-gate w-full max-w-[540px] overflow-hidden rounded-xl border border-white/[0.12] bg-[#111113] text-zinc-200 shadow-[0_24px_70px_rgba(0,0,0,0.85)]"
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0D0D10] px-5 py-4">
          <div className="flex items-center gap-2.5">
            {kind === "windows" ? (
              <Monitor className="h-4 w-4 text-zinc-200" />
            ) : (
              <ShieldCheck className="h-4 w-4 text-zinc-200" />
            )}
            <h3 className="text-[16px] font-semibold tracking-tight text-zinc-100">
              {kind === "windows"
                ? isEs
                  ? "Guía de Windows"
                  : "Windows Guide"
                : isEs
                  ? "Privacidad y Cumplimiento ToS"
                  : "Privacy & ToS Compliance"}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEs ? "Cerrar" : "Close"}
            className="rounded-md border border-white/[0.08] bg-white/[0.04] p-1 text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 bg-[#111113] px-5 py-5 text-[13.5px] leading-relaxed text-zinc-200">
          {kind === "windows" ? (
            <>
              <p className="text-zinc-200">
                {isEs
                  ? "Para habilitar la detección pasiva de combates y botín en Windows:"
                  : "To enable passive live combat & loot detection on Windows:"}
              </p>
              <ol className="list-decimal space-y-2 pl-5 text-zinc-200">
                <li>
                  {isEs
                    ? "Instala Npcap con la opción «Install Npcap in WinPcap API-compatible Mode» marcada."
                    : "Install Npcap with «Install Npcap in WinPcap API-compatible Mode» enabled."}
                </li>
                <li>
                  {isEs
                    ? "Si usas Móvil QR en tu red local, permite el puerto TCP local de Pandora en el Firewall de Windows (perfil Privado)."
                    : "If you use Mobile QR on your LAN, allow Pandora's local TCP port in Windows Defender Firewall (Private network)."}
                </li>
                <li>
                  {isEs
                    ? "Comprueba en Ajustes el estado «Conectado» y selecciona tu adaptador de red si usas VPN."
                    : "Check «Connected» status in Settings and pick your network adapter if using a VPN."}
                </li>
              </ol>
            </>
          ) : (
            <>
              <p className="text-zinc-200">
                {isEs
                  ? "Pandora es 100% local (offline-first con SQLite en tu equipo) y de código abierto bajo licencia GPL-3.0."
                  : "Pandora is 100% local (offline-first SQLite on your machine) and open-source under GPL-3.0."}
              </p>
              <ul className="list-disc space-y-2 pl-5 text-zinc-200">
                <li>
                  {isEs
                    ? "Sin telemetría, sin cuentas externas y sin venta de datos: tus cofres, repartos y avatares permanecen en tu PC."
                    : "Zero telemetry, zero external accounts, and zero tracking: your chest logs, loot splits, and avatars stay on your PC."}
                </li>
                <li>
                  {isEs
                    ? "Cumplimiento Albion Online: sin overlays sobre el juego, sin lectura de memoria, sin automatización ni inyección."
                    : "Albion Online ToS safe: no in-game overlays, no memory reading, no automation or packet injection."}
                </li>
                <li>
                  {isEs
                    ? "Solo consulta APIs públicas (Killboard oficial, Albion Data Project y noticias oficiales) y captura pasiva de solo lectura."
                    : "Only queries public APIs (official Killboard, Albion Data Project, and official news) plus read-only passive traffic inspection."}
                </li>
              </ul>
            </>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-white/[0.08] bg-[#0D0D10] px-5 py-3">
          <div className="flex items-center gap-2">
            {kind === "windows" && onOpenSettings && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
                className="wl-btn-primary rounded-md px-3.5 py-1.5 text-[12.5px]"
              >
                {isEs ? "Abrir Ajustes" : "Open Settings"}
              </button>
            )}
            <button
              type="button"
              onClick={() => void api.openExternalUrl(GITHUB_REPO_URL)}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"
            >
              <span>GitHub</span>
              <ExternalLink className="h-3 w-3" />
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="wl-btn-secondary rounded-md px-3.5 py-1.5 text-[12.5px]"
          >
            {isEs ? "Cerrar" : "Close"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
