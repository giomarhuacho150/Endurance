import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, Monitor, ShieldCheck, X } from "lucide-react";
import { TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import type { Language } from "../types/endurance";

export const GITHUB_REPO_URL = "https://github.com/giomarhuacho150/Endurance";

export type EnduranceInfoDialogKind = "windows" | "privacy";

interface EnduranceInfoDialogProps {
  kind: EnduranceInfoDialogKind | null;
  language: Language;
  onClose: () => void;
  onOpenSettings?: () => void;
  onNotify?: (msg: string) => void;
}

export function EnduranceInfoDialog({
  kind,
  language,
  onClose,
  onOpenSettings,
  onNotify,
}: EnduranceInfoDialogProps) {
  const isEs = language === "es";
  const t = TEXT[language];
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

  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || !kind) return;
    node.showModal();
    return () => node.close();
  }, [kind]);

  if (!kind) return null;

  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby="endurance-info-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="endurance-modal-dialog fixed inset-0 m-0 flex h-screen max-h-none w-screen max-w-none items-center justify-center border-0 bg-transparent p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div aria-hidden className="endurance-modal-scrim pointer-events-none fixed inset-0" />
      <div
        className="endurance-obsidian-shell relative wl-animate-gate flex max-h-[90vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl text-zinc-200"
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] shrink-0 px-6 py-4">
          <div className="flex items-center gap-2.5">
            {kind === "windows" ? (
              <Monitor className="h-4 w-4 text-zinc-200" />
            ) : (
              <ShieldCheck className="h-4 w-4 text-zinc-200" />
            )}
            <h3 id="endurance-info-title" className="font-display text-lg font-semibold tracking-tight text-zinc-100">
              {kind === "windows"
                ? isEs
                  ? "Guía de Windows"
                  : "Windows Guide"
                : t.privacyTitle}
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

        <div className="min-h-0 space-y-3.5 overflow-y-auto overscroll-contain px-6 py-5 text-[13.5px] leading-relaxed text-zinc-200">
          {kind === "windows" ? (
            <>
              <p className="text-zinc-200">
                {isEs
                  ? "Para habilitar la detección pasiva de combates y botín en Windows:"
                  : "To enable passive live combat & loot detection on Windows:"}
              </p>
              <ol className="list-decimal space-y-2 pl-5 text-zinc-200">
                <li>
                  {t.npcapMode}
                </li>
                <li>
                  {t.smartScreenGuide}<br />{t.smartControl}<br />{t.smartControlPath}
                </li>
                <li>
                  {isEs
                    ? "Si usas Móvil QR en tu red local, permite el puerto TCP local de Endurance en el Firewall de Windows (perfil Privado)."
                    : "If you use Mobile QR on your LAN, allow Endurance's local TCP port in Windows Defender Firewall (Private network)."}
                </li>
                <li>
                  {isEs
                    ? "Comprueba en Ajustes el estado «Conectado» y selecciona tu adaptador de red si usas VPN."
                    : "Check «Connected» status in Settings and pick your network adapter if using a VPN."}
                </li>
              </ol>
            </>
          ) : (
            <dl className="space-y-4">
              {[
                [t.privacyTrafficTitle, t.privacyTraffic],
                [t.privacyClientTitle, t.privacyClient],
                [t.privacyPlayTitle, t.privacyPlay],
                [t.privacyLocalTitle, t.privacyLocal],
                [t.privacyNetworkTitle, t.privacyNetwork],
                [t.privacySourceTitle, t.privacySource],
              ].map(([title, description]) => (
                <div key={title}>
                  <dt className="font-display text-base font-semibold text-ice">{title}</dt>
                  <dd className="mt-0.5 text-zinc-300">{description}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-white/[0.08] shrink-0 px-6 py-3">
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
    </dialog>,
    document.body,
  );
}
