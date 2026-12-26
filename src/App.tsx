import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import albionBg from "./assets/albion-bg.jpg";
import {
  Sidebar,
  PandoraShieldMark,
  type ActiveTab,
} from "./components/Sidebar";
import { MarketplaceBoard } from "./components/MarketplaceBoard";
import { WelcomeGate } from "./components/WelcomeGate";
import { normalizeAvatarKey, resolvePlayerAvatar } from "./lib/avatar";
import { sanitizeUserMessage } from "./lib/i18n";
import { api } from "./lib/tauri";
import type {
  AlbionServer,
  AppConfig,
  GuildProfile,
  Language,
  PlayerProfileSnapshot,
  RegionPlayerSession,
} from "./types/pandora";
import { CombatLootView } from "./views/CombatLootView";
import { HomeView } from "./views/HomeView";
import { MarketView } from "./views/MarketView";
import { MobileQrView } from "./views/MobileQrView";
import { PvpHistoryView } from "./views/PvpHistoryView";
import { SettingsView } from "./views/SettingsView";

const FALLBACK_CONFIG: AppConfig = {
  language: "es",
  active_server: "americas",
  active_profile_id: null,
  price_cache_ttl_secs: 900,
  cta_min_assists: 5,
  dedupe_window_secs: 5,
  player_name: null,
  player_id: null,
  player_main_weapon: null,
  player_avatar: null,
  player_avatars: {},
  region_sessions: {},
  live_capture_enabled: true,
  capture_adapter: null,
  capture_debug_log: false,
};

const ALL_SERVERS: AlbionServer[] = ["americas", "europe", "asia"];

export interface SyncPlayerResult {
  ok: boolean;
  error?: string;
}

export default function App() {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [activeTab, setActiveTab] = useState<ActiveTab>("home");
  const [config, setConfig] = useState<AppConfig>(FALLBACK_CONFIG);
  const [activeProfile, setActiveProfile] = useState<GuildProfile | null>(null);
  const [regionSnapshots, setRegionSnapshots] = useState<
    Record<string, PlayerProfileSnapshot>
  >({});
  const [syncingPlayer, setSyncingPlayer] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const autoRefreshedKeysRef = useRef<Set<string>>(new Set());

  const notify = useCallback(
    (msg: string) => {
      const clean = sanitizeUserMessage(msg, config.language);
      if (clean) setToast(clean);
    },
    [config.language],
  );

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  const reloadBootstrap = useCallback(async () => {
    try {
      const payload = await api.bootstrapApp();
      setConfig(payload.config);
      setActiveProfile(payload.active_profile);
      const nextSnaps: Record<string, PlayerProfileSnapshot> = {
        ...(payload.region_snapshots ?? {}),
      };
      if (payload.player_snapshot && !nextSnaps[payload.player_snapshot.server]) {
        nextSnaps[payload.player_snapshot.server] = payload.player_snapshot;
      }
      setRegionSnapshots(nextSnaps);
    } catch {
      /* gracefully allow preview outside Tauri runtime */
    } finally {
      setBootstrapping(false);
    }
  }, []);

  useEffect(() => {
    void reloadBootstrap();
  }, [reloadBootstrap]);

  const activeServer = config.active_server;
  const regionSessions = useMemo<Record<string, RegionPlayerSession>>(
    () => config.region_sessions ?? {},
    [config.region_sessions],
  );
  const hasRegionSessions = Object.keys(regionSessions).length > 0;
  const activeRegionSession = regionSessions[activeServer] ?? null;

  const activePlayerName = hasRegionSessions
    ? (activeRegionSession?.player_name ?? null)
    : (config.player_name ?? null);
  const activePlayerId = hasRegionSessions
    ? (activeRegionSession?.player_id ?? null)
    : (config.player_id ?? null);

  const hasVerifiedPlayer = Boolean(
    activePlayerName?.trim() && activePlayerId?.trim(),
  );

  const playerSnapshot = useMemo(() => {
    const snap = regionSnapshots[activeServer] ?? null;
    if (!snap || !activePlayerId) return null;
    return snap.player_id === activePlayerId ? snap : null;
  }, [regionSnapshots, activeServer, activePlayerId]);

  const savedRegions = useMemo(
    () =>
      ALL_SERVERS.filter((srv) => Boolean(regionSessions[srv]?.player_id)).map(
        (srv) => ({
          server: srv,
          playerName: regionSessions[srv].player_name,
        }),
      ),
    [regionSessions],
  );

  // Silently refresh cached player profile once per (server, player_id) if cache is missing or lacks PvE/PvP valuations.
  useEffect(() => {
    if (bootstrapping || !hasVerifiedPlayer || !activePlayerId || !activePlayerName) {
      return;
    }
    const refreshKey = `${activeServer}:${activePlayerId}`;
    if (autoRefreshedKeysRef.current.has(refreshKey)) return;

    const missingPvpValuation = Boolean(
      playerSnapshot &&
        playerSnapshot.combats.length > 0 &&
        playerSnapshot.combats.every(
          (c) =>
            typeof c.estimated_gear_value !== "number" ||
            c.estimated_gear_value === 0,
        ),
    );
    const needsRefresh =
      !playerSnapshot ||
      playerSnapshot.player_id !== activePlayerId ||
      typeof playerSnapshot.pve_fame !== "number" ||
      (playerSnapshot.pve_fame === 0 && playerSnapshot.kill_fame > 0) ||
      missingPvpValuation;
    if (!needsRefresh) return;

    autoRefreshedKeysRef.current.add(refreshKey);
    const server = activeServer;
    const nick = activePlayerName;
    const pid = activePlayerId;

    api
      .syncPlayerProfile(server, nick, pid)
      .then((snap) => {
        setRegionSnapshots((prev) => ({ ...prev, [server]: snap }));
        setConfig((prev) => {
          const nextSessions = { ...(prev.region_sessions ?? {}) };
          const prevSession = nextSessions[server];
          nextSessions[server] = {
            player_name: snap.name,
            player_id: snap.player_id,
            player_main_weapon:
              snap.latest_equipment.MainHand?.Type ??
              prevSession?.player_main_weapon ??
              null,
          };
          if (prev.active_server !== server) {
            return { ...prev, region_sessions: nextSessions };
          }
          return {
            ...prev,
            region_sessions: nextSessions,
            player_name: snap.name,
            player_id: snap.player_id,
            player_main_weapon: nextSessions[server].player_main_weapon ?? null,
          };
        });
      })
      .catch(() => {
        /* stay quiet when offline */
      });
  }, [
    bootstrapping,
    hasVerifiedPlayer,
    activeServer,
    activePlayerId,
    activePlayerName,
    playerSnapshot,
  ]);

  async function handleSaveConfig(nextConfig: AppConfig) {
    setConfig(nextConfig);
    try {
      const saved = await api.saveAppConfig(nextConfig);
      setConfig(saved);
    } catch (err) {
      if (String(err).trim()) {
        notify(String(err));
      }
    }
  }

  function handleChangeLanguage(lang: Language) {
    void handleSaveConfig({ ...config, language: lang });
  }

  function handleChangeServer(server: AlbionServer) {
    if (server === config.active_server) return;
    const targetSession = (config.region_sessions ?? {})[server] ?? null;
    const nextAvatar = targetSession
      ? resolvePlayerAvatar(config, targetSession.player_name)
      : null;
    const nextConfig: AppConfig = {
      ...config,
      active_server: server,
      player_name: targetSession?.player_name ?? null,
      player_id: targetSession?.player_id ?? null,
      player_main_weapon: targetSession?.player_main_weapon ?? null,
      player_avatar: nextAvatar,
    };
    void handleSaveConfig(nextConfig);
  }

  async function handleLogoutRegion() {
    const server = config.active_server;
    const nextSessions = { ...(config.region_sessions ?? {}) };
    delete nextSessions[server];
    const optimistic: AppConfig = {
      ...config,
      region_sessions: nextSessions,
      player_name: null,
      player_id: null,
      player_main_weapon: null,
      player_avatar: null,
    };
    setConfig(optimistic);
    setRegionSnapshots((prev) => {
      const next = { ...prev };
      delete next[server];
      return next;
    });
    try {
      const saved = await api.logoutRegion(server);
      setConfig(saved);
    } catch {
      /* fallback already applied in state */
    }
  }

  async function handleSyncPlayer(
    server: AlbionServer,
    nick: string,
    playerId?: string | null,
    options?: { silentErrorToast?: boolean },
  ): Promise<SyncPlayerResult> {
    setSyncingPlayer(true);
    try {
      const snap = await api.syncPlayerProfile(server, nick, playerId);
      setRegionSnapshots((prev) => ({ ...prev, [server]: snap }));
      setConfig((prev) => {
        const nextAvatars = { ...(prev.player_avatars ?? {}) };
        const prevKey = normalizeAvatarKey(prev.player_name);
        if (prevKey && prev.player_avatar && !nextAvatars[prevKey]) {
          nextAvatars[prevKey] = prev.player_avatar;
        }
        const nextKey = normalizeAvatarKey(snap.name);
        const scopedAvatar = nextKey ? (nextAvatars[nextKey] ?? null) : null;

        const nextSessions = { ...(prev.region_sessions ?? {}) };
        const prevRegionSession = nextSessions[server];
        const sameRegionPlayer =
          prevRegionSession?.player_id === snap.player_id;
        const nextWeapon =
          snap.latest_equipment.MainHand?.Type ??
          (sameRegionPlayer ? prevRegionSession?.player_main_weapon ?? null : null);

        nextSessions[server] = {
          player_name: snap.name,
          player_id: snap.player_id,
          player_main_weapon: nextWeapon,
        };

        return {
          ...prev,
          active_server: server,
          player_name: snap.name,
          player_id: snap.player_id,
          player_avatar: scopedAvatar,
          player_avatars: nextAvatars,
          player_main_weapon: nextWeapon,
          region_sessions: nextSessions,
        };
      });
      if (!hasVerifiedPlayer) {
        setActiveTab("home");
      }
      notify(
        config.language === "es"
          ? `${snap.name} listo.`
          : `${snap.name} ready.`,
      );
      return { ok: true };
    } catch (err) {
      const clean = sanitizeUserMessage(String(err), config.language);
      if (!options?.silentErrorToast && clean) {
        setToast(clean);
      }
      return { ok: false, error: clean };
    } finally {
      setSyncingPlayer(false);
    }
  }

  async function handleVerifyWelcomePlayer(
    server: AlbionServer,
    nick: string,
  ): Promise<SyncPlayerResult> {
    return handleSyncPlayer(server, nick, null, { silentErrorToast: true });
  }

  return (
    <div className="relative flex h-screen w-screen overflow-hidden bg-[#050506] text-[#FAFAFA]">
      {/* Global Living Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        <img
          src={albionBg}
          alt=""
          className="h-full w-full scale-105 object-cover object-center blur-[7px] saturate-[1.1]"
        />
        <div className="absolute inset-0 bg-gradient-to-br from-[#050506]/82 via-[#08080A]/76 to-[#050506]/84" />
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 80% 60% at 62% 20%, rgba(226, 184, 102, 0.06), transparent 70%)",
          }}
        />
      </div>

      {bootstrapping ? (
        <div className="relative z-10 flex h-full w-full items-center justify-center">
          <div className="animate-pulse">
            <PandoraShieldMark size={64} />
          </div>
        </div>
      ) : !hasVerifiedPlayer ? (
        <WelcomeGate
          language={config.language}
          initialServer={activeServer}
          initialNick=""
          verifying={syncingPlayer}
          savedRegions={savedRegions}
          onSelectSavedRegion={handleChangeServer}
          onChangeLanguage={handleChangeLanguage}
          onVerifyPlayer={handleVerifyWelcomePlayer}
        />
      ) : (
        <>
          <Sidebar
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            language={config.language}
            activeServer={activeServer}
            onChangeServer={handleChangeServer}
            onLogoutRegion={() => void handleLogoutRegion()}
            config={config}
            playerSnapshot={playerSnapshot}
          />

          <main className="relative z-10 flex-1 overflow-y-auto bg-transparent px-6 py-7 lg:px-10">
            <div className="mx-auto max-w-[1220px]">
              {activeTab === "home" && (
                <HomeView
                  language={config.language}
                  config={config}
                  activeServer={activeServer}
                  playerSnapshot={playerSnapshot}
                  syncingPlayer={syncingPlayer}
                  onSyncPlayer={handleSyncPlayer}
                  onOpenSettings={() => setActiveTab("settings")}
                  onNotify={notify}
                />
              )}
              {activeTab === "combatloot" && (
                <CombatLootView
                  language={config.language}
                  activeProfile={activeProfile}
                  playerSnapshot={playerSnapshot}
                  onNotify={notify}
                />
              )}
              {activeTab === "pvp" && (
                <PvpHistoryView
                  language={config.language}
                  playerSnapshot={playerSnapshot}
                  syncingPlayer={syncingPlayer}
                  onSyncPlayer={handleSyncPlayer}
                />
              )}
              {activeTab === "market" && (
                <MarketView
                  language={config.language}
                  server={activeServer}
                  onNotify={notify}
                />
              )}
              {activeTab === "marketplace" && (
                <MarketplaceBoard
                  language={config.language}
                  server={activeServer}
                  playerName={playerSnapshot?.name ?? activePlayerName ?? null}
                  onNotify={notify}
                />
              )}
              {activeTab === "mobileqr" && (
                <MobileQrView language={config.language} onNotify={notify} />
              )}
              {activeTab === "settings" && (
                <SettingsView
                  config={config}
                  playerSnapshot={playerSnapshot}
                  onChangeLanguage={handleChangeLanguage}
                  onSaveConfig={handleSaveConfig}
                  onNotify={notify}
                />
              )}
            </div>
          </main>
        </>
      )}

      {toast && (
        <div className="wl-animate-toast fixed right-6 bottom-6 z-50 rounded-xl border border-white/[0.12] border-t-white/[0.18] bg-[#101014]/84 px-4 py-2.5 text-[13.5px] font-medium text-[#FAFAFA] shadow-2xl backdrop-blur-xl">
          {toast}
        </div>
      )}
    </div>
  );
}
