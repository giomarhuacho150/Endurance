import { useEffect, useRef, useState } from "react";
import { useDismissLayer } from "../lib/shortcuts";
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
  onNotify?: (msg: string) => void;
}

export function PandoraInfoDialog({
  kind,
  language,
  onClose,
  onOpenSettings,
  onNotify,
}: PandoraInfoDialogProps) {
  const isEs = language === "es";
  const [openingGithub, setOpeningGithub] = useState(false);
  const githubLockRef = useRef(false);
  const githubTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (githubTimerRef.current !== null) {
        window.clearTimeout(githubTimerRef.current);
        githubTimerRef.current = null;
      }
      githubLockRef.current = false;
    };
  }, []);

  async function handleOpenGithub() {
    if (githubLockRef.current) return;
    githubLockRef.current = true;
    setOpeningGithub(true);
    if (githubTimerRef.current !== null) {
      window.clearTimeout(githubTimerRef.current);
      githubTimerRef.current = null;
    }
    try {
      await api.openExternalUrl(GITHUB_REPO_URL);
      onNotify?.(isEs ? "Abierto en tu navegador" : "Opened in your browser");
      githubTimerRef.current = window.setTimeout(() => {
        githubTimerRef.current = null;
        githubLockRef.current = false;
        setOpeningGithub(false);
      }, 900);
    } catch {
      githubLockRef.current = false;
      setOpeningGithub(false);
      onNotify?.(isEs ? "No se pudo abrir el navegador." : "Could not open browser.");
    }
  }

  useDismissLayer(!!kind, onClose);

  if (!kind) return null;

  return createPortal(
    <div
      className="pandora-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="wl-animate-gate w-full max-w-[540px] overflow-hidden rounded-xl border border-white/[0.12] bg-surface text-zinc-200 shadow-[0_24px_70px_rgba(0,0,0,0.85)]"
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] bg-inset px-5 py-4">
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
                  ? "Privacidad y cumplimiento de Albion Online"
                  : "Privacy & Albion Online compliance"}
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

        <div className="space-y-3.5 bg-surface px-5 py-5 text-[13.5px] leading-relaxed text-zinc-200">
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
                    ? "Instala Npcap y pulsa «Comprobar de nuevo» en Configuración."
                    : "Install Npcap and select “Check again” in Settings."}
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
                  ? "Pandora funciona de forma local en tu equipo y respeta tus datos."
                  : "Pandora runs locally on your machine and respects your data."}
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
                    : "Albion Online compliance: no in-game overlays, no memory reading, no automation or packet injection."}
                </li>
                <li>
                  {isEs
                    ? "Solo consulta datos públicos de Albion Online (Killboard oficial, precios de mercado y noticias oficiales) y lectura pasiva."
                    : "Only queries public Albion Online data (official Killboard, market prices, and official news) plus read-only passive detection."}
                </li>
              </ul>
            </>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-white/[0.08] bg-inset px-5 py-3">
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
              disabled={openingGithub}
              onClick={() => void handleOpenGithub()}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] disabled:opacity-55"
            >
              <span>{openingGithub ? (isEs ? "Abriendo…" : "Opening…") : "GitHub"}</span>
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
