import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  ExternalLink,
  Globe,
  Monitor,
  ShieldCheck,
  X,
} from "lucide-react";
import { PandoraShieldMark } from "./TopNav";
import { api } from "../lib/tauri";
import type { Language } from "../types/pandora";

interface AppFooterProps {
  language: Language;
  onChangeLanguage: (lang: Language) => void;
  onOpenSettings?: () => void;
}

const GITHUB_REPO_URL = "https://github.com/giomarhuacho150/Pandora";

type InfoDialogKind = "windows" | "privacy" | null;

export function AppFooter({
  language,
  onChangeLanguage,
  onOpenSettings,
}: AppFooterProps) {
  const isEs = language === "es";
  const [dialog, setDialog] = useState<InfoDialogKind>(null);

  useEffect(() => {
    if (!dialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDialog(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog]);

  return (
    <>
      <footer className="relative mt-8 w-full border-t border-white/[0.08] bg-[#090C12]">
        <div className="mx-auto grid max-w-[1380px] grid-cols-1 items-center gap-8 px-5 py-7 md:grid-cols-12 lg:px-8">
          {/* LEFT: Pandora Mark, Version, Open-Source Note */}
          <div className="space-y-2.5 md:col-span-5">
            <div className="flex items-center gap-3">
              <PandoraShieldMark size={34} />
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[15.5px] font-semibold tracking-tight text-zinc-100">
                    Pandora
                  </span>
                  <span className="code-mono rounded border border-white/[0.09] bg-white/[0.04] px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-400">
                    v1.0
                  </span>
                  <span className="code-mono rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-500">
                    GPL-3.0
                  </span>
                </div>
                <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
                  {isEs
                    ? "Proyecto comunitario open-source · No afiliado a Sandbox Interactive GmbH"
                    : "Open-source community project · Not affiliated with Sandbox Interactive GmbH"}
                </p>
              </div>
            </div>
          </div>

          {/* CENTER: Quick Links & Language Columns */}
          <div className="grid grid-cols-2 gap-6 md:col-span-4">
            <div className="space-y-2">
              <div className="text-[12px] font-semibold text-zinc-400">
                {isEs ? "Guías y legal" : "Guides & legal"}
              </div>
              <ul className="space-y-1.5 text-[12.5px]">
                <li>
                  <button
                    type="button"
                    onClick={() => setDialog("windows")}
                    className="inline-flex items-center gap-1.5 text-zinc-300 transition-colors hover:text-white"
                  >
                    <Monitor className="h-3.5 w-3.5 text-zinc-500" />
                    <span>{isEs ? "Guía de Windows" : "Windows Guide"}</span>
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => setDialog("privacy")}
                    className="inline-flex items-center gap-1.5 text-zinc-300 transition-colors hover:text-white"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-zinc-500" />
                    <span>{isEs ? "Privacidad y ToS" : "Privacy & ToS"}</span>
                  </button>
                </li>
              </ul>
            </div>

            <div className="space-y-2">
              <div className="text-[12px] font-semibold text-zinc-400">
                {isEs ? "Comunidad" : "Community"}
              </div>
              <ul className="space-y-2 text-[12.5px]">
                <li>
                  <button
                    type="button"
                    onClick={() => void api.openExternalUrl(GITHUB_REPO_URL)}
                    className="inline-flex items-center gap-1.5 text-zinc-300 transition-colors hover:text-white"
                  >
                    <span>
                      {isEs ? "Repositorio GitHub" : "GitHub Repository"}
                    </span>
                    <ExternalLink className="h-3 w-3 text-zinc-500" />
                  </button>
                </li>
                <li>
                  <div className="inline-flex items-center gap-2">
                    <Globe className="h-3.5 w-3.5 text-zinc-500" />
                    <div className="inline-flex rounded-md border border-white/[0.08] bg-[#121721] p-0.5 text-[11px] font-semibold">
                      {(["es", "en"] as const).map((lang) => (
                        <button
                          key={lang}
                          type="button"
                          onClick={() => onChangeLanguage(lang)}
                          className={`rounded px-2 py-0.5 transition-colors ${
                            language === lang
                              ? "bg-zinc-100 text-zinc-950"
                              : "text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          {lang.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                </li>
              </ul>
            </div>
          </div>

          {/* RIGHT: Farewell Animated Art */}
          <div className="flex justify-start md:col-span-3 md:justify-end">
            <div className="relative h-[104px] w-[144px] overflow-hidden rounded-lg border border-white/[0.08] bg-[#0B0E14] shadow-[0_10px_24px_rgba(0,0,0,0.55)]">
              <img
                src="/assets/footer-art.gif"
                alt={isEs ? "Hasta la próxima aventura" : "See you in Albion"}
                draggable={false}
                className="h-full w-full object-cover object-center opacity-88 contrast-[1.03] saturate-[0.92]"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                  background:
                    "radial-gradient(ellipse 84% 80% at 50% 48%, transparent 50%, rgba(9,12,18,0.72) 100%)",
                }}
              />
            </div>
          </div>
        </div>
      </footer>

      {/* Info Modal: Windows Guide / Privacy & ToS */}
      {dialog &&
        createPortal(
          <div
            className="wl-animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setDialog(null);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              className="wl-animate-gate w-full max-w-[540px] overflow-hidden rounded-xl border border-white/[0.12] bg-[#121721] text-zinc-200 shadow-[0_24px_70px_rgba(0,0,0,0.85)]"
            >
              <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0E131C] px-5 py-4">
                <div className="flex items-center gap-2.5">
                  {dialog === "windows" ? (
                    <Monitor className="h-4 w-4 text-zinc-200" />
                  ) : (
                    <ShieldCheck className="h-4 w-4 text-zinc-200" />
                  )}
                  <h3 className="text-[16px] font-semibold tracking-tight text-zinc-100">
                    {dialog === "windows"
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
                  onClick={() => setDialog(null)}
                  className="rounded-md border border-white/[0.08] bg-white/[0.04] p-1 text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-3.5 bg-[#121721] px-5 py-5 text-[13.5px] leading-relaxed text-zinc-200">
                {dialog === "windows" ? (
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
                          ? "Abre Ajustes en Pandora para comprobar el estado «Conectado» y elegir tu adaptador de red si usas VPN."
                          : "Open Settings in Pandora to verify «Connected» status and pick your network adapter if using a VPN."}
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

              <div className="flex items-center justify-between border-t border-white/[0.08] bg-[#0E131C] px-5 py-3">
                <div className="flex items-center gap-2">
                  {dialog === "windows" && onOpenSettings && (
                    <button
                      type="button"
                      onClick={() => {
                        setDialog(null);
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
                  onClick={() => setDialog(null)}
                  className="wl-btn-secondary rounded-md px-3.5 py-1.5 text-[12.5px]"
                >
                  {isEs ? "Cerrar" : "Close"}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
