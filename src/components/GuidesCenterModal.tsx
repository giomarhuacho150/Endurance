import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import { CardArt } from "./BannerArt";
import { api, copyToClipboard } from "../lib/tauri";
import type { Language } from "../types/pandora";

export type GuideOs = "windows" | "linux" | "macos";

const NPCAP_URL = "https://npcap.com/#download";
const GITHUB_RELEASES_URL = "https://github.com/giomarhuacho150/Pandora/releases";
const HERO_TEXT_SHADOW = "0 1px 3px rgba(6,10,18,0.72), 0 2px 10px rgba(6,10,18,0.34)";

const GUIDE_BACKDROPS: Record<GuideOs, string> = {
  windows: "/assets/banners/wallpaper-fort-sterling-winter.jpg",
  linux: "/assets/banners/wallpaper-crystal-league.jpg",
  macos: "/assets/banners/banner-20.jpg",
};

const GUIDE_TABS: { id: GuideOs; label: string }[] = [
  { id: "windows", label: "Windows" },
  { id: "linux", label: "Linux" },
  { id: "macos", label: "macOS" },
];

export function detectGuideOs(diagnosticOs?: string | null): GuideOs {
  const raw = (diagnosticOs ?? "").trim().toLowerCase();
  if (raw === "linux" || raw === "windows" || raw === "macos") return raw;
  if (raw === "darwin") return "macos";
  if (typeof navigator !== "undefined") {
    const nav = navigator as Navigator & {
      userAgentData?: { platform?: string };
    };
    const platform = (
      nav.userAgentData?.platform ??
      nav.platform ??
      ""
    ).toLowerCase();
    const ua = (nav.userAgent ?? "").toLowerCase();
    const combined = `${platform} ${ua}`;
    if (combined.includes("mac") || combined.includes("darwin")) return "macos";
    if (
      combined.includes("linux") ||
      combined.includes("x11") ||
      combined.includes("ubuntu") ||
      combined.includes("fedora") ||
      combined.includes("arch")
    ) {
      return "linux";
    }
    if (combined.includes("win")) return "windows";
  }
  return "windows";
}

function CooldownLinkButton({
  url,
  label,
  isEs,
  primary = false,
  onNotify,
}: {
  url: string;
  label: string;
  isEs: boolean;
  primary?: boolean;
  onNotify?: (msg: string) => void;
}) {
  const [opening, setOpening] = useState(false);
  const lockRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      lockRef.current = false;
    };
  }, []);

  async function handleClick() {
    if (lockRef.current) return;
    lockRef.current = true;
    setOpening(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    try {
      await api.openExternalUrl(url);
      onNotify?.(isEs ? "Abierto en tu navegador" : "Opened in your browser");
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        lockRef.current = false;
        setOpening(false);
      }, 900);
    } catch {
      lockRef.current = false;
      setOpening(false);
      onNotify?.(isEs ? "No se pudo abrir el navegador." : "Could not open browser.");
    }
  }

  return (
    <button
      type="button"
      disabled={opening}
      onClick={() => void handleClick()}
      className={
        primary
          ? "pandora-press pandora-sunlight-active relative inline-flex items-center gap-2 rounded-lg border border-ice/40 bg-ice-sky/[0.16] px-4 py-2 text-[13px] font-semibold text-ice hover:border-ice/55 hover:bg-ice-sky/[0.24] hover:text-white disabled:opacity-55"
          : "wl-btn-secondary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px] disabled:opacity-55"
      }
    >
      <span>{opening ? (isEs ? "Abriendo…" : "Opening…") : label}</span>
      <ExternalLink className="size-3.5" />
    </button>
  );
}

function FrostedCommandStrip({
  command,
  label,
  isEs,
  onNotify,
}: {
  command: string;
  label?: string;
  isEs: boolean;
  onNotify: (msg: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function handleCopy() {
    if (await copyToClipboard(command)) {
      setCopied(true);
      onNotify(isEs ? "Comando copiado." : "Command copied.");
    }
  }

  const multiline = command.includes("\n");

  return (
    <div className="space-y-1.5">
      {label && (
        <div className="px-0.5 text-[12px] font-medium text-zinc-300">{label}</div>
      )}
      <div
        className={`flex gap-3 rounded-xl border border-white/[0.11] bg-white/[0.045] px-4 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] ${
          multiline ? "items-start" : "items-center"
        }`}
      >
        <code className="code-mono selectable-text min-w-0 flex-1 overflow-x-auto whitespace-pre text-[12.5px] leading-relaxed text-zinc-100">
          {command}
        </code>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="pandora-press inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.06] px-2.5 py-1.5 text-[12px] font-medium text-zinc-100 hover:border-ice/35 hover:bg-white/[0.11] hover:text-ice"
        >
          {copied ? <Check className="size-3.5 text-ice" /> : <Copy className="size-3.5" />}
          <span>{copied ? (isEs ? "Copiado" : "Copied") : (isEs ? "Copiar" : "Copy")}</span>
        </button>
      </div>
    </div>
  );
}

function EditorialStep({
  index,
  title,
  children,
}: {
  index: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <li className="grid grid-cols-1 gap-2 py-6 first:pt-4 last:pb-2 sm:grid-cols-[44px_minmax(0,1fr)] sm:gap-5">
      <span
        aria-hidden="true"
        className="font-display pt-0.5 text-[13px] font-semibold tracking-wider text-ice/85 tabular-nums"
      >
        {index}
      </span>
      <div className="min-w-0 space-y-3">
        <h4 className="font-display text-[17px] font-semibold tracking-tight text-white">
          {title}
        </h4>
        <div className="space-y-3 text-[14px] leading-[1.7] text-zinc-200">{children}</div>
      </div>
    </li>
  );
}

function EditorialHero({
  src,
  badge,
  title,
  lead,
}: {
  src: string;
  badge: string;
  title: string;
  lead: string;
}) {
  return (
    <div className="relative flex min-h-[200px] w-full items-end overflow-hidden px-6 pt-12 pb-6 sm:min-h-[232px] sm:px-10 sm:pb-7">
      <CardArt src={src} className="brightness-[0.94] saturate-[1.12]" />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[rgba(16,21,32,0.92)] via-[rgba(14,19,30,0.34)] to-transparent"
      />
      <div
        className="relative z-10 max-w-2xl space-y-2.5"
        style={{ textShadow: HERO_TEXT_SHADOW }}
      >
        <span className="inline-flex items-center rounded border border-white/[0.14] bg-white/[0.08] px-2.5 py-0.5 text-[11.5px] font-medium text-zinc-100">
          {badge}
        </span>
        <h2 className="font-display text-[24px] font-bold leading-tight tracking-tight text-white sm:text-[30px]">
          {title}
        </h2>
        <p className="text-[14px] leading-relaxed text-zinc-200">{lead}</p>
      </div>
    </div>
  );
}

export function GuidesCenterModal({
  open,
  language,
  detectedOs,
  linuxCommandHint,
  onClose,
  onNotify,
}: {
  open: boolean;
  language: Language;
  detectedOs?: string | null;
  linuxCommandHint?: string | null;
  onClose: () => void;
  onNotify: (msg: string) => void;
}) {
  const isEs = language === "es";
  const dialogRef = useRef<HTMLDialogElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const previousFocusRef = useRef<Element | null>(null);
  const [userTab, setUserTab] = useState<GuideOs | null>(null);
  const autoOs = detectGuideOs(detectedOs);
  const tab: GuideOs = userTab ?? autoOs;

  useEffect(() => {
    if (!open) {
      setUserTab(null);
    }
  }, [open]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      previousFocusRef.current = document.activeElement;
      if (!dialog.open) dialog.showModal();
      // Focus the neutral modal shell rather than letting showModal() auto-focus
      // the first tab button (which would paint a focus ring on Windows while
      // Linux/macOS is selected).
      shellRef.current?.focus({ preventScroll: true });
    } else if (dialog.open) {
      dialog.close();
    }
    return () => {
      if (dialog.open) dialog.close();
      const prev = previousFocusRef.current;
      if (prev instanceof HTMLElement && prev.isConnected) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    if (open && articleRef.current) {
      articleRef.current.scrollTop = 0;
    }
  }, [open, tab]);

  if (!open) return null;

  const tabIndex = GUIDE_TABS.findIndex((item) => item.id === tab);
  const effectiveLinuxCmd = autoOs === "linux" ? linuxCommandHint : null;

  function handleTabKeyDown(event: React.KeyboardEvent, idx: number) {
    let next = idx;
    if (event.key === "ArrowRight") next = (idx + 1) % GUIDE_TABS.length;
    else if (event.key === "ArrowLeft") next = (idx - 1 + GUIDE_TABS.length) % GUIDE_TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = GUIDE_TABS.length - 1;
    else return;
    event.preventDefault();
    const target = GUIDE_TABS[next];
    setUserTab(target.id);
    tabRefs.current[next]?.focus();
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      aria-label={isEs ? "Centro de Guías" : "Guides Center"}
      className="pandora-scrim m-auto overflow-visible border-0 bg-transparent p-0 text-white"
    >
      <div
        ref={shellRef}
        tabIndex={-1}
        data-modal-shell=""
        className="pandora-glass-elevated relative isolate flex max-h-[min(calc(100vh-48px),960px)] w-[92vw] max-w-4xl flex-col overflow-hidden rounded-2xl focus:outline-none"
      >
        {/* Full-bleed diffused Albion backdrop illuminating the frosted editorial sheet */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
        >
          <div className="absolute -inset-8 blur-[18px] saturate-[1.2] brightness-[0.9]">
            {GUIDE_TABS.map((item) => (
              <CardArt
                key={item.id}
                src={GUIDE_BACKDROPS[item.id]}
                className={`motion-safe:transition-opacity motion-safe:duration-500 motion-safe:ease-(--wl-ease) ${
                  tab === item.id ? "opacity-100" : "opacity-0"
                }`}
              />
            ))}
          </div>
          <div className="absolute inset-0 bg-[rgba(15,20,31,0.58)]" />
        </div>

        {/* Sticky Editorial Header */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/[0.10] bg-white/[0.04] px-6 py-3.5 sm:px-8">
          <div className="flex min-w-0 items-center gap-2.5">
            <h3 className="font-display text-[16px] font-semibold tracking-tight text-white">
              {isEs ? "Centro de Guías" : "Guides Center"}
            </h3>
            <span aria-hidden className="hidden text-zinc-400 sm:inline">
              ·
            </span>
            <span className="hidden truncate text-[12.5px] text-zinc-300 sm:inline">
              {isEs ? "Configuración y detección pasiva" : "Setup & passive detection"}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <div
              role="tablist"
              aria-label={isEs ? "Sistema operativo" : "Operating system"}
              className="relative grid w-[240px] grid-cols-3 rounded-full border border-white/[0.12] bg-white/[0.05] p-1 text-[12.5px]"
            >
              <span
                aria-hidden
                className="wl-slide pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-full"
                style={{
                  transform: `translate3d(${tabIndex * 100}%,0,0)`,
                  background: "linear-gradient(var(--pandora-ice-glow), var(--pandora-ice-tint))",
                  boxShadow: "var(--pandora-ice-rim), var(--pandora-ice-halo)",
                }}
              />
              {GUIDE_TABS.map((item, idx) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    ref={(node) => {
                      tabRefs.current[idx] = node;
                    }}
                    type="button"
                    role="tab"
                    id={`guide-tab-${item.id}`}
                    aria-controls={`guide-panel-${item.id}`}
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    onClick={() => setUserTab(item.id)}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    className={`pandora-press relative z-10 rounded-full py-1.5 font-semibold motion-safe:transition-colors ${
                      active ? "text-ice" : "text-slate-200 hover:text-white"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label={isEs ? "Cerrar" : "Close"}
              className="pandora-press pandora-sunlight-hover relative rounded-lg p-1.5 text-zinc-300 hover:text-ice"
            >
              <X className="size-4.5" />
            </button>
          </div>
        </header>

        {/* Scrollable Editorial Article Body */}
        <article
          ref={articleRef}
          key={tab}
          id={`guide-panel-${tab}`}
          role="tabpanel"
          aria-labelledby={`guide-tab-${tab}`}
          className="pandora-swap min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          {tab === "windows" && (
            <>
              <EditorialHero
                src={GUIDE_BACKDROPS.windows}
                badge="Windows 10 · 11"
                title={isEs ? "Detección en vivo con Npcap" : "Live detection with Npcap"}
                lead={
                  isEs
                    ? "Lectura pasiva de solo lectura sobre la red de Albion Online, sin tocar la memoria del juego ni añadir superposiciones."
                    : "Read-only passive listening on Albion Online network traffic, with zero memory access or overlays."
                }
              />
              <div className="px-6 pt-4 pb-10 sm:px-10 sm:pb-12">
                <ol className="divide-y divide-white/[0.08]">
                  <EditorialStep
                    index="01"
                    title={isEs ? "Descarga el instalador oficial de Npcap" : "Download the official Npcap installer"}
                  >
                    <p>
                      {isEs
                        ? "Npcap es el controlador gratuito que permite a Pandora escuchar de forma pasiva los eventos de red de Albion Online en Windows 10 y Windows 11."
                        : "Npcap is the free driver that lets Pandora passively listen to Albion Online network events on Windows 10 and Windows 11."}
                    </p>
                    <div className="pt-0.5">
                      <CooldownLinkButton
                        primary
                        isEs={isEs}
                        url={NPCAP_URL}
                        label={isEs ? "Descargar Npcap (npcap.com)" : "Download Npcap (npcap.com)"}
                        onNotify={onNotify}
                      />
                    </div>
                  </EditorialStep>

                  <EditorialStep
                    index="02"
                    title={isEs ? "Instala el controlador" : "Install the driver"}
                  >
                    <p>
                      {isEs
                        ? "Pandora reconoce Npcap directamente. La compatibilidad con WinPcap es opcional. Si el acceso está limitado a administradores, necesitarás autorización para iniciar la detección."
                        : "Pandora detects Npcap directly. WinPcap compatibility is optional. If access is restricted to administrators, you’ll need approval to start detection."}
                    </p>
                  </EditorialStep>

                  <EditorialStep
                    index="03"
                    title={isEs ? "Permite Pandora en el Firewall para Móvil QR" : "Allow Pandora through Windows Firewall for Mobile QR"}
                  >
                    <p>
                      {isEs
                        ? "Al activar la pantalla móvil, Windows preguntará si deseas permitir conexiones en redes privadas. Marca «Redes privadas». Si omitiste ese aviso, permite el puerto TCP 47920 de entrada en Windows Defender Firewall dentro de tu red local."
                        : "When you enable Mobile display, Windows asks whether to allow connections on Private networks. Check «Private networks». If you dismissed that prompt, allow inbound TCP port 47920 in Windows Defender Firewall on your local network."}
                    </p>
                  </EditorialStep>

                  <EditorialStep
                    index="04"
                    title={isEs ? "Comprobación rápida" : "Quick verification"}
                  >
                    <ul className="list-disc space-y-1.5 pl-5 text-zinc-200">
                      <li>
                        {isEs
                          ? "Pulsa «Comprobar de nuevo» en Configuración y confirma que Detección en vivo muestre «Esperando a Albion» o «Conectado»."
                          : "Select “Check again” in Settings and confirm Live detection shows «Waiting for Albion» or «Connected»."}
                      </li>
                      <li>
                        {isEs
                          ? "Si usas ExitLag, GearUP o una VPN, abre Opciones avanzadas y elige el adaptador de red correspondiente."
                          : "If you use ExitLag, GearUP, or a VPN, open Advanced options and select the matching network adapter."}
                      </li>
                    </ul>
                  </EditorialStep>
                </ol>
              </div>
            </>
          )}

          {tab === "linux" && (
            <>
              <EditorialHero
                src={GUIDE_BACKDROPS.linux}
                badge="Linux · libpcap"
                title={isEs ? "Captura pasiva sin ejecutar como root" : "Passive capture without running as root"}
                lead={
                  isEs
                    ? "Concede únicamente capacidades de lectura de red a Pandora y mantén toda la interfaz de escritorio sin privilegios."
                    : "Grant network-read capabilities only and keep the entire desktop interface unprivileged."
                }
              />
              <div className="px-6 pt-4 pb-10 sm:px-10 sm:pb-12">
                <ol className="divide-y divide-white/[0.08]">
                  <EditorialStep
                    index="01"
                    title={isEs ? "Instala libpcap en tu distribución" : "Install libpcap on your distribution"}
                  >
                    <div className="space-y-3">
                      <FrostedCommandStrip
                        isEs={isEs}
                        label="Ubuntu · Debian · Pop!_OS"
                        command="sudo apt install libpcap0.8"
                        onNotify={onNotify}
                      />
                      <FrostedCommandStrip
                        isEs={isEs}
                        label="Arch · Manjaro · EndeavourOS"
                        command="sudo pacman -S libpcap"
                        onNotify={onNotify}
                      />
                      <FrostedCommandStrip
                        isEs={isEs}
                        label="Fedora · Nobara"
                        command="sudo dnf install libpcap"
                        onNotify={onNotify}
                      />
                    </div>
                  </EditorialStep>

                  <EditorialStep
                    index="02"
                    title={isEs ? "Concede permiso de lectura de red" : "Grant network read capability"}
                  >
                    <p>
                      {isEs
                        ? "En paquetes nativos o tras extraer el AppImage, aplica la capacidad una sola vez para capturar sin contraseña en cada sesión:"
                        : "On native packages or an extracted AppImage, apply this capability once to capture without a password each session:"}
                    </p>
                    {effectiveLinuxCmd ? (
                      <FrostedCommandStrip
                        isEs={isEs}
                        label={isEs ? "Permiso permanente" : "Permanent capability"}
                        command={effectiveLinuxCmd}
                        onNotify={onNotify}
                      />
                    ) : (
                      <p>{isEs ? "Abre esta guía en Linux para ver la ruta de Pandora." : "Open this guide on Linux to see Pandora’s path."}</p>
                    )}
                    <p className="text-[13px] text-zinc-300">
                      {isEs
                        ? "Si ejecutas el archivo .AppImage directamente, también puedes pulsar «Autorizar esta sesión» en Detección en vivo."
                        : "If running the .AppImage directly, you can also click «Authorize this session» under Live detection."}
                    </p>
                  </EditorialStep>

                  <EditorialStep
                    index="03"
                    title={isEs ? "Abre el puerto TCP 47920 para Móvil QR" : "Open TCP port 47920 for Mobile QR"}
                  >
                    <p>
                      {isEs
                        ? "Si tienes el cortafuegos activo, permite la conexión de tu teléfono o tablet en la misma red Wi-Fi:"
                        : "If your firewall is active, allow your phone or tablet on the same local Wi-Fi network:"}
                    </p>
                    <div className="space-y-3">
                      <FrostedCommandStrip
                        isEs={isEs}
                        label="UFW (Ubuntu · Debian · Arch)"
                        command="sudo ufw allow 47920/tcp"
                        onNotify={onNotify}
                      />
                      <FrostedCommandStrip
                        isEs={isEs}
                        label="Firewalld (Fedora · openSUSE)"
                        command="sudo firewall-cmd --add-port=47920/tcp --permanent && sudo firewall-cmd --reload"
                        onNotify={onNotify}
                      />
                    </div>
                  </EditorialStep>

                  <EditorialStep
                    index="04"
                    title={isEs ? "Verifica la detección en vivo" : "Verify live detection"}
                  >
                    <p>
                      {isEs
                        ? "Abre Albion Online, entra en tu personaje y despliega «Diagnóstico» dentro de Detección en vivo para confirmar que los mensajes recibidos aumentan con normalidad."
                        : "Launch Albion Online, log into your character, and expand «Diagnostics» under Live detection to confirm received messages are increasing."}
                    </p>
                  </EditorialStep>
                </ol>
              </div>
            </>
          )}

          {tab === "macos" && (
            <>
              <EditorialHero
                src={GUIDE_BACKDROPS.macos}
                badge={isEs ? "Próximamente · Compilación manual" : "Coming soon · Manual build"}
                title={isEs ? "Soporte para macOS y ChmodBPF" : "macOS support & ChmodBPF"}
                lead={
                  isEs
                    ? "Los instaladores firmados para Apple Silicon e Intel están en camino. Mientras tanto, puedes compilar Pandora desde el código fuente."
                    : "Signed installers for Apple Silicon and Intel are on the way. In the meantime, you can build Pandora from source."
                }
              />
              <div className="px-6 pt-4 pb-10 sm:px-10 sm:pb-12">
                <ol className="divide-y divide-white/[0.08]">
                  <EditorialStep
                    index="01"
                    title={isEs ? "Habilita el acceso BPF (ChmodBPF)" : "Enable BPF capture access (ChmodBPF)"}
                  >
                    <p>
                      {isEs
                        ? "En macOS la captura pasiva requiere permiso de lectura sobre /dev/bpf*. Puedes instalar ChmodBPF (incluido con Wireshark) o conceder el permiso temporalmente:"
                        : "Passive capture on macOS requires read permission on /dev/bpf*. Install ChmodBPF (included with Wireshark) or grant read access temporarily:"}
                    </p>
                    <FrostedCommandStrip
                      isEs={isEs}
                      label={isEs ? "Permiso BPF temporal" : "Temporary BPF permission"}
                      command="sudo chgrp admin /dev/bpf* && sudo chmod g+r /dev/bpf*"
                      onNotify={onNotify}
                    />
                  </EditorialStep>

                  <EditorialStep
                    index="02"
                    title={isEs ? "Compila Pandora desde el código fuente" : "Build Pandora from source"}
                  >
                    <p>
                      {isEs
                        ? "Con Rust stable, Node.js 22 y pnpm instalados, ejecuta estos comandos en Terminal:"
                        : "With Rust stable, Node.js 22, and pnpm installed, run these commands in Terminal:"}
                    </p>
                    <FrostedCommandStrip
                      isEs={isEs}
                      label="Terminal (macOS)"
                      command={"git clone https://github.com/giomarhuacho150/Pandora.git\ncd Pandora\npnpm install --frozen-lockfile\npnpm tauri build"}
                      onNotify={onNotify}
                    />
                  </EditorialStep>

                  <EditorialStep
                    index="03"
                    title={isEs ? "Sigue las versiones publicadas en GitHub" : "Follow releases on GitHub"}
                  >
                    <p>
                      {isEs
                        ? "Publicaremos los paquetes .dmg y las notas de versión para macOS directamente en el repositorio oficial."
                        : "Official .dmg bundles and macOS release notes will be published directly on the GitHub Releases page."}
                    </p>
                    <div className="pt-0.5">
                      <CooldownLinkButton
                        primary
                        isEs={isEs}
                        url={GITHUB_RELEASES_URL}
                        label={isEs ? "Abrir GitHub Releases" : "Open GitHub Releases"}
                        onNotify={onNotify}
                      />
                    </div>
                  </EditorialStep>
                </ol>
              </div>
            </>
          )}
        </article>
      </div>
    </dialog>,
    document.body,
  );
}
