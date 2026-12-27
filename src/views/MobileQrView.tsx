import { useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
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

  const deviceCountLabel = isEs
    ? status.connected_clients === 1
      ? "1 conectado"
      : `${status.connected_clients} conectados`
    : status.connected_clients === 1
      ? "1 connected"
      : `${status.connected_clients} connected`;

  return (
    <div className="space-y-4 pb-6">
      <PageHeader
        title={isEs ? "Móvil QR" : "Mobile QR"}
        actions={
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleToggle()}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-[13px] font-semibold transition-all active:scale-[0.98] disabled:opacity-50 ${
              status.running
                ? "border border-[#F87171]/40 bg-[#F87171]/14 text-[#FCA5A5] hover:bg-[#F87171]/22"
                : "wl-btn-primary"
            }`}
          >
            <Power className="h-4 w-4" />
            <span>
              {status.running
                ? isEs
                  ? "Detener"
                  : "Stop"
                : isEs
                  ? "Activar pantalla móvil"
                  : "Start mobile screen"}
            </span>
          </button>
        }
      />

      {/* Single Clean QR Card */}
      <Panel className="mx-auto max-w-[600px] overflow-hidden">
        {/* Status Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-5 py-3">
          <div className="flex items-center gap-2.5">
            <span
              className={`h-2 w-2 rounded-full ${
                status.running ? "bg-emerald-400" : "bg-zinc-500"
              }`}
            />
            <span className="text-[13px] font-semibold text-zinc-100">
              {status.running
                ? isEs
                  ? "Activa en tu red local"
                  : "Active on local network"
                : isEs
                  ? "Desactivada"
                  : "Off"}
            </span>
          </div>

          <div className="tabular-nums flex items-center gap-3 text-[12px] text-zinc-300">
            <span>
              {isEs ? "Puerto" : "Port"} {activePort}
            </span>
            <span className="text-zinc-500">·</span>
            <span className="inline-flex items-center gap-1.5">
              <Eye className="h-3.5 w-3.5 text-zinc-400" />
              {deviceCountLabel}
            </span>
          </div>
        </div>

        {/* Crisp QR Stage + 1 Short Caption */}
        <div className="flex flex-col items-center px-5 py-6 text-center">
          {status.running && qrImageSrc ? (
            <>
              <div className="rounded-xl border border-white/[0.18] bg-[#FAFAFA] p-3 shadow-[0_14px_40px_rgba(0,0,0,0.5)]">
                <img
                  src={qrImageSrc}
                  alt={isEs ? "Código QR de Pandora" : "Pandora QR code"}
                  className="h-52 w-52 select-none"
                  draggable={false}
                />
              </div>
              <p className="mt-3.5 text-[13px] text-zinc-200">
                {isEs
                  ? "Escanea desde tu móvil en la misma red Wi-Fi (solo lectura)."
                  : "Scan from your phone on the same Wi-Fi network (read-only)."}
              </p>
            </>
          ) : (
            <div className="flex flex-col items-center gap-3 py-4">
              <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-white/[0.12] bg-white/[0.04] text-zinc-300">
                <QrCode className="h-7 w-7" />
              </div>
              <p className="text-[13px] text-zinc-300">
                {isEs
                  ? "Activa la pantalla móvil para ver tu sesión y CombatLoot en el navegador de tu teléfono."
                  : "Start the mobile screen to view your live session and CombatLoot in your phone browser."}
              </p>
            </div>
          )}

          {/* Compact Copyable Link Row when active */}
          {status.running && status.url && (
            <div className="mt-4 flex w-full items-center gap-2">
              <div className="wl-input code-mono flex-1 truncate rounded-lg px-3 py-2 text-left text-[12px] text-zinc-200">
                {status.url}
              </div>
              <button
                type="button"
                onClick={() => void handleCopyUrl()}
                className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-[12.5px]"
              >
                {copiedUrl ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#34D399]" />
                    <span>{isEs ? "Copiado" : "Copied"}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 text-zinc-300" />
                    <span>{isEs ? "Copiar" : "Copy"}</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {/* Compact Collapsible Firewall Tip */}
        <div className="border-t border-white/[0.08] bg-white/[0.02]">
          <button
            type="button"
            onClick={() => setHelpOpen((prev) => !prev)}
            aria-expanded={helpOpen}
            className="flex w-full items-center justify-between gap-2 px-5 py-2.5 text-left text-[12.5px] font-medium text-zinc-300 transition-colors hover:text-zinc-50"
          >
            <span>
              {isEs ? "¿No carga en el móvil?" : "Not loading on your phone?"}
            </span>
            {helpOpen ? (
              <ChevronUp className="h-4 w-4 text-zinc-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-zinc-400" />
            )}
          </button>

          {helpOpen && (
            <div className="space-y-2.5 border-t border-white/[0.07] px-5 py-3.5 text-[12.5px] text-zinc-300">
              <p className="leading-relaxed">
                {isEs
                  ? `Pandora usa el puerto TCP ${activePort} en tu red local. Solo necesitas permitirlo una vez en el firewall:`
                  : `Pandora uses TCP port ${activePort} on your local network. Allow it once in your firewall:`}
              </p>

              <div className="flex items-center gap-2">
                <code className="code-mono flex-1 overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0B0E14] px-3 py-1.5 text-[12px] text-zinc-100">
                  {linuxFirewallCmd}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyFirewallCmd()}
                  className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
                >
                  {copiedFirewall ? (
                    <Check className="h-3.5 w-3.5 text-[#34D399]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-zinc-300" />
                  )}
                  <span>{isEs ? "Copiar" : "Copy"}</span>
                </button>
              </div>

              <p className="text-[12px] text-zinc-400">
                {isEs
                  ? `Windows: permite el acceso en red privada para Pandora (puerto TCP ${activePort}) en el Firewall de Windows.`
                  : `Windows: allow private network access for Pandora (TCP port ${activePort}) in Windows Firewall.`}
              </p>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
