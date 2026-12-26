import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Eye,
  Power,
  QrCode,
  ShieldCheck,
  Smartphone,
  Wifi,
} from "lucide-react";
import { PageHeader, Panel } from "../components/ui";
import { subscribeLanQrStatus } from "../lib/session";
import { api, copyToClipboard } from "../lib/tauri";
import type { LanQrStatus, Language } from "../types/pandora";

interface MobileQrViewProps {
  language: Language;
  onNotify: (msg: string) => void;
}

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
  const [copied, setCopied] = useState(false);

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
          isEs
            ? "Pantalla móvil desactivada."
            : "Mobile screen stopped.",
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
    setCopied(true);
    onNotify(isEs ? "Enlace copiado." : "Link copied.");
    setTimeout(() => setCopied(false), 1800);
  }

  const qrImageSrc = status.qr_svg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(status.qr_svg)}`
    : null;

  const deviceCountLabel = isEs
    ? status.connected_clients === 1
      ? "1 dispositivo conectado"
      : `${status.connected_clients} dispositivos conectados`
    : status.connected_clients === 1
      ? "1 connected device"
      : `${status.connected_clients} connected devices`;

  return (
    <div className="space-y-6 pb-6">
      <PageHeader
        title={isEs ? "Móvil QR" : "Mobile QR"}
        subtitle={
          isEs
            ? "Usa tu móvil o tablet como segunda pantalla en vivo para ver tu sesión y CombatLoot sin salir del juego."
            : "Use your phone or tablet as a live second screen to view your session and CombatLoot without leaving the game."
        }
        actions={
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleToggle()}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-[13.5px] font-semibold transition-all active:scale-[0.98] disabled:opacity-50 ${
              status.running
                ? "border border-[#F87171]/35 bg-[#F87171]/14 text-[#FCA5A5] hover:bg-[#F87171]/22"
                : "wl-btn-primary"
            }`}
          >
            <Power className="h-4 w-4" />
            <span>
              {status.running
                ? isEs
                  ? "Detener pantalla móvil"
                  : "Stop mobile screen"
                : isEs
                  ? "Activar pantalla móvil"
                  : "Start mobile screen"}
            </span>
          </button>
        }
      />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: QR Code Stage */}
        <Panel className="wl-stagger-1 flex flex-col items-center justify-center p-6 text-center lg:col-span-5">
          {status.running && qrImageSrc ? (
            <div className="flex flex-col items-center space-y-4">
              <div className="rounded-2xl border border-white/[0.18] bg-[#FAFAFA] p-3.5 shadow-[0_18px_50px_rgba(0,0,0,0.55)]">
                <img
                  src={qrImageSrc}
                  alt={isEs ? "Código QR de Pandora" : "Pandora QR code"}
                  className="h-56 w-56 select-none"
                  draggable={false}
                />
              </div>

              <div className="space-y-1">
                <div className="text-[14px] font-semibold text-[#FAFAFA]">
                  {isEs
                    ? "Escanea con la cámara de tu móvil"
                    : "Scan with your phone camera"}
                </div>
                <p className="text-[12px] text-[#98989F]">
                  {isEs
                    ? "Se abre al instante en el navegador, sin instalar nada."
                    : "Opens instantly in your mobile browser, no install needed."}
                </p>
              </div>
            </div>
          ) : (
            <div className="flex max-w-xs flex-col items-center space-y-4 py-8">
              <div className="flex h-20 w-20 items-center justify-center rounded-2xl border border-white/[0.1] bg-white/[0.04] text-[#E2B866]">
                <QrCode className="h-10 w-10" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-[16px] font-semibold text-[#FAFAFA]">
                  {isEs ? "Segunda pantalla apagada" : "Second screen is off"}
                </h3>
                <p className="text-[13px] leading-relaxed text-[#98989F]">
                  {isEs
                    ? "Actívala para generar un código QR privado y ver tu tiempo, cofres, objetos recogidos y CombatLoot en tu móvil."
                    : "Turn it on to generate a private QR code and watch your timer, chests, pickups, and CombatLoot on your phone."}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleToggle()}
                className="wl-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-[13.5px]"
              >
                <Power className="h-4 w-4" />
                <span>
                  {isEs ? "Activar ahora" : "Turn on now"}
                </span>
              </button>
            </div>
          )}
        </Panel>

        {/* Right: Connection Status, Copyable Link, Wi-Fi & Privacy Info */}
        <div className="space-y-4 lg:col-span-7">
          <Panel className="wl-stagger-2 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
              <div className="flex items-center gap-2.5">
                <Smartphone className="h-4 w-4 text-[#E2B866]" />
                <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
                  {isEs ? "Estado de conexión" : "Connection status"}
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${
                    status.running
                      ? "border-emerald-400/30 bg-emerald-400/12 text-[#34D399]"
                      : "border-white/[0.09] bg-white/[0.04] text-[#98989F]"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      status.running ? "bg-emerald-400" : "bg-[#71717A]"
                    }`}
                  />
                  <span>
                    {status.running
                      ? isEs
                        ? "Activa en tu Wi-Fi"
                        : "Active on Wi-Fi"
                      : isEs
                        ? "Desactivada"
                        : "Off"}
                  </span>
                </span>

                <span className="tabular-nums inline-flex items-center gap-1.5 rounded-full border border-white/[0.09] bg-white/[0.04] px-2.5 py-0.5 text-[11.5px] font-semibold text-[#D4D4D8]">
                  <Eye className="h-3.5 w-3.5 text-[#E2B866]" />
                  <span>{deviceCountLabel}</span>
                </span>
              </div>
            </div>

            <div className="space-y-4 p-5">
              {/* Local LAN URL */}
              <div className="space-y-1.5">
                <label className="text-[12px] font-medium text-[#98989F]">
                  {isEs
                    ? "Enlace privado en tu red local"
                    : "Private local network link"}
                </label>
                <div className="flex items-center gap-2">
                  <div className="wl-input code-mono flex-1 truncate rounded-xl px-3.5 py-2.5 text-[12.5px] text-[#D4D4D8]">
                    {status.url ??
                      (isEs
                        ? "Activa la pantalla móvil para crear un enlace temporal"
                        : "Turn on mobile screen to generate a temporary link")}
                  </div>
                  <button
                    type="button"
                    disabled={!status.url}
                    onClick={() => void handleCopyUrl()}
                    className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-[13px]"
                  >
                    {copied ? (
                      <>
                        <Check className="h-4 w-4 text-[#34D399]" />
                        <span>{isEs ? "Copiado" : "Copied"}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-4 w-4" />
                        <span>{isEs ? "Copiar" : "Copy"}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Same Wi-Fi Note & Read-Only Privacy Guarantees */}
              <div className="grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-4 sm:grid-cols-2">
                <div className="flex items-start gap-3 rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5">
                  <Wifi className="mt-0.5 h-4 w-4 shrink-0 text-[#E2B866]" />
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-semibold text-[#FAFAFA]">
                      {isEs ? "Misma red Wi-Fi" : "Same Wi-Fi network"}
                    </div>
                    <p className="text-[12px] leading-relaxed text-[#98989F]">
                      {isEs
                        ? "Tu móvil y tu PC deben estar conectados a la misma red Wi-Fi o router local."
                        : "Your phone and PC must be connected to the same local Wi-Fi or router."}
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3 rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#34D399]" />
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-semibold text-[#FAFAFA]">
                      {isEs
                        ? "Privado y de solo lectura"
                        : "Private & read-only"}
                    </div>
                    <p className="text-[12px] leading-relaxed text-[#98989F]">
                      {isEs
                        ? "Nunca sale a internet y genera una clave nueva cada vez que lo activas."
                        : "Stays strictly on your local network with a fresh private key every time you start it."}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </Panel>

          {/* What appears on the phone */}
          <Panel className="wl-stagger-3 p-5">
            <h4 className="text-[13.5px] font-semibold text-[#FAFAFA]">
              {isEs
                ? "Qué verás en tu móvil en tiempo real"
                : "What updates live on your phone"}
            </h4>
            <ul className="mt-2.5 grid grid-cols-1 gap-2 text-[12.5px] text-[#98989F] sm:grid-cols-2">
              <li className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-[#34D399]" />
                <span>
                  {isEs
                    ? "Estado de conexión, zona y cronómetro"
                    : "Connection status, zone & timer"}
                </span>
              </li>
              <li className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-[#E2B866]" />
                <span>
                  {isEs
                    ? "Plata estimada, plata/h y cofres"
                    : "Estimated silver, silver/h & chests"}
                </span>
              </li>
              <li className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-[#38BDF8]" />
                <span>
                  {isEs
                    ? "Objetos recogidos, bolsas, runas y almas"
                    : "Recent pickups, bags, runes & souls"}
                </span>
              </li>
              <li className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-[#C084FC]" />
                <span>
                  {isEs
                    ? "Grupo, daño, curación y botín de CombatLoot"
                    : "CombatLoot party, damage, healing & loot"}
                </span>
              </li>
            </ul>
          </Panel>
        </div>
      </div>
    </div>
  );
}
