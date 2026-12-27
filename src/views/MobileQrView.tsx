import { useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Power,
  QrCode,
} from "lucide-react";
import { PageHeader, Panel } from "../components/ui";
import { subscribeLanQrStatus } from "../lib/session";
import { api, copyToClipboard } from "../lib/tauri";
import type { LanQrStatus, Language } from "../types/pandora";

interface MobileQrViewProps {
  language: Language;
  onNotify: (msg: string) => void;
}

const DEFAULT_LAN_PORT = 47920;

const EMPTY_STATUS: LanQrStatus = {
  running: false,
  url: null,
  lan_ip: null,
  port: null,
  qr_svg: null,
  connected_clients: 0,
  error: null,
};

export function MobileQrView({ language, onNotify }: MobileQrViewProps) {
  const isEs = language === "es";
  const [status, setStatus] = useState<LanQrStatus>(EMPTY_STATUS);
  const [busy, setBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedFirewall, setCopiedFirewall] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .getLanQrStatus()
      .then((st) => {
        if (active) setStatus(st);
      })
      .catch(() => {
        /* ignore outside desktop runtime */
      });

    let unlisten = () => {};
    void subscribeLanQrStatus((next) => {
      if (active) setStatus(next);
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      active = false;
      unlisten();
    };
  }, []);

  async function handleToggle() {
    setBusy(true);
    try {
      if (status.running) {
        const next = await api.stopLanQr();
        setStatus(next);
        onNotify(
          isEs ? "Pantalla móvil desactivada." : "Mobile screen stopped.",
        );
      } else {
        const next = await api.startLanQr(language);
        setStatus(next);
        onNotify(
          isEs
            ? "Pantalla móvil lista. Escanea el QR con tu móvil."
            : "Mobile screen ready. Scan the QR code with your phone.",
        );
      }
    } catch (err) {
      onNotify(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyUrl() {
    if (!status.url) return;
    const ok = await copyToClipboard(status.url);
    if (!ok) return;
    setCopiedUrl(true);
    onNotify(isEs ? "Enlace copiado." : "Link copied.");
    setTimeout(() => setCopiedUrl(false), 1800);
  }

  const activePort = status.port ?? DEFAULT_LAN_PORT;
  const linuxFirewallCmd = `sudo ufw allow ${activePort}/tcp`;

  async function handleCopyFirewallCmd() {
    const ok = await copyToClipboard(linuxFirewallCmd);
    if (!ok) return;
    setCopiedFirewall(true);
    onNotify(isEs ? "Comando copiado." : "Command copied.");
    setTimeout(() => setCopiedFirewall(false), 1800);
  }

  const qrImageSrc = status.qr_svg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(status.qr_svg)}`
    : null;

  const statusText = status.running
    ? isEs
      ? `Activa · ${status.connected_clients} ${status.connected_clients === 1 ? "conectado" : "conectados"}`
      : `Active · ${status.connected_clients} connected`
    : isEs
      ? "Desactivada"
      : "Off";

  return (
    <div className="space-y-5 pb-8">
      <PageHeader
        title={isEs ? "Móvil QR" : "Mobile QR"}
        subtitle={
          isEs
            ? "Consulta tu sesión de CombatLoot desde el navegador de tu teléfono."
            : "View your live CombatLoot session in your phone browser."
        }
      />

      {/* Player-First Minimal QR Card */}
      <Panel className="mx-auto max-w-[540px] overflow-hidden">
        {/* Clean Minimal Status & Toggle Header (zero port/technical clutter) */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span
              className={`h-2 w-2 rounded-full ${
                status.running ? "bg-emerald-400" : "bg-zinc-600"
              }`}
            />
            <span className="tabular-nums text-[13px] font-medium text-zinc-200">
              {statusText}
            </span>
          </div>

          {status.running && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleToggle()}
              className="wl-btn-secondary inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-[12.5px] font-semibold transition-all active:scale-[0.98] disabled:opacity-50"
            >
              <Power className="h-3.5 w-3.5" />
              <span>{isEs ? "Desactivar" : "Turn off"}</span>
            </button>
          )}
        </div>

        {/* Crisp QR Stage */}
        <div className="flex flex-col items-center px-6 py-8 text-center">
          {status.running && qrImageSrc ? (
            <>
              <div className="rounded-xl border border-white/[0.16] bg-white p-3.5 shadow-[0_18px_44px_rgba(0,0,0,0.65)]">
                <img
                  src={qrImageSrc}
                  alt={isEs ? "Código QR de Pandora" : "Pandora QR code"}
                  className="h-56 w-56 select-none"
                  draggable={false}
                />
              </div>
              <p className="mt-4 max-w-sm text-[13px] text-zinc-300">
                {isEs
                  ? "Escanea el código con la cámara de tu móvil conectado a la misma red Wi-Fi."
                  : "Scan the code with your phone camera on the same Wi-Fi network."}
              </p>

              {status.url && (
                <div className="mt-5 flex w-full items-center gap-2">
                  <div className="wl-input code-mono flex-1 truncate rounded-md px-3 py-2 text-left text-[12px] text-zinc-200">
                    {status.url}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl()}
                    className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-2 text-[12.5px]"
                  >
                    {copiedUrl ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        <span>{isEs ? "Copiado" : "Copied"}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 text-zinc-400" />
                        <span>{isEs ? "Copiar enlace" : "Copy link"}</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-col items-center gap-4 py-4">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#161619] text-zinc-400">
                <QrCode className="h-8 w-8" />
              </div>
              <div className="space-y-1">
                <div className="text-[15px] font-semibold text-zinc-100">
                  {isEs
                    ? "Tu móvil como segunda pantalla"
                    : "Use your phone as a second screen"}
                </div>
                <p className="max-w-xs text-[13px] text-zinc-400">
                  {isEs
                    ? "Activa la pantalla móvil y escanea el QR para seguir tu botín y tiempo en vivo."
                    : "Enable the mobile screen and scan the QR code to follow your live loot and timer."}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleToggle()}
                className="wl-btn-primary mt-1 inline-flex items-center gap-2 rounded-md px-5 py-2.5 text-[13px]"
              >
                <Power className="h-4 w-4" />
                <span>
                  {isEs ? "Activar pantalla móvil" : "Enable mobile screen"}
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Collapsed Help Drawer (firewall & port details tucked neatly away) */}
        <div className="border-t border-white/[0.08] bg-[#0D0D10]">
          <button
            type="button"
            onClick={() => setHelpOpen((prev) => !prev)}
            aria-expanded={helpOpen}
            className="flex w-full items-center justify-between gap-2 px-5 py-3 text-left text-[12.5px] font-medium text-zinc-400 transition-colors hover:text-zinc-100"
          >
            <span>
              {isEs ? "¿No carga en el móvil?" : "Not loading on your phone?"}
            </span>
            {helpOpen ? (
              <ChevronUp className="h-4 w-4 text-zinc-500" />
            ) : (
              <ChevronDown className="h-4 w-4 text-zinc-500" />
            )}
          </button>

          {helpOpen && (
            <div className="space-y-3 border-t border-white/[0.07] px-5 py-4 text-[12.5px] text-zinc-300">
              <p className="leading-relaxed text-zinc-400">
                {isEs
                  ? `Asegúrate de que tu PC y móvil estén en el mismo Wi-Fi. Si tu firewall bloquea la conexión, permite el puerto TCP ${activePort} una sola vez:`
                  : `Make sure your PC and phone share the same Wi-Fi. If your firewall blocks the connection, allow TCP port ${activePort} once:`}
              </p>

              <div className="flex items-center gap-2">
                <code className="code-mono flex-1 overflow-x-auto rounded-md border border-white/[0.08] bg-[#09090B] px-3 py-2 text-[12px] text-zinc-200">
                  {linuxFirewallCmd}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyFirewallCmd()}
                  className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-2 text-[12px]"
                >
                  {copiedFirewall ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-zinc-400" />
                  )}
                  <span>{isEs ? "Copiar" : "Copy"}</span>
                </button>
              </div>

              <p className="text-[12px] text-zinc-500">
                {isEs
                  ? `Windows: permite Pandora en red privada (puerto TCP ${activePort}) en el Firewall de Windows.`
                  : `Windows: allow Pandora on private networks (TCP port ${activePort}) in Windows Firewall.`}
              </p>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
