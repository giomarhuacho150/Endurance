import { useCallback, useEffect, useRef, useState } from "react";
import albionBg from "./assets/albion-bg.jpg";
import {
  Sidebar,
  PandoraShieldMark,
  type ActiveTab,
} from "./components/Sidebar";
import { WelcomeGate } from "./components/WelcomeGate";
import { normalizeAvatarKey } from "./lib/avatar";
import { sanitizeUserMessage } from "./lib/i18n";
import { api } from "./lib/tauri";
import type {
  AlbionServer,
  AppConfig,
  GuildProfile,
  Language,
  PlayerProfileSnapshot,
} from "./types/pandora";
import { CombatLootView } from "./views/CombatLootView";
import { HomeView } from "./views/HomeView";
import { MarketView } from "./views/MarketView";
import { PvpHistoryView } from "./views/PvpHistoryView";
import { RegearsView } from "./views/RegearsView";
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
};

export interface SyncPlayerResult {
  ok: boolean;
  error?: string;
}

export default function App() {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [activeTab, setActiveTab] = useState<ActiveTab>("home");
  const [config, setConfig] = useState<AppConfig>(FALLBACK_CONFIG);
  const [activeProfile, setActiveProfile] = useState<GuildProfile | null>(null);
  const [playerSnapshot, setPlayerSnapshot] =
    useState<PlayerProfileSnapshot | null>(null);
  const [syncingPlayer, setSyncingPlayer] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const autoRefreshedRef = useRef(false);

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
      setPlayerSnapshot(payload.player_snapshot ?? null);
    } catch {
      /* gracefully allow preview outside Tauri runtime */
    } finally {
      setBootstrapping(false);
    }
  }, []);

  useEffect(() => {
    void reloadBootstrap();
  }, [reloadBootstrap]);

  const hasVerifiedPlayer = Boolean(
    config.player_name?.trim() && config.player_id?.trim(),
  );

  // Silently refresh cached player profile once if an older cache lacks PvE fame or PvP gear values.
  useEffect(() => {
    if (bootstrapping || !hasVerifiedPlayer || autoRefreshedRef.current) return;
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
      playerSnapshot.player_id !== config.player_id ||
      typeof playerSnapshot.pve_fame !== "number" ||
      (playerSnapshot.pve_fame === 0 && playerSnapshot.kill_fame > 0) ||
      missingPvpValuation;
    if (!needsRefresh) return;

    autoRefreshedRef.current = true;
    const server = playerSnapshot?.server ?? config.active_server;
    const nick = config.player_name ?? "";
    const pid = config.player_id ?? null;

    api
      .syncPlayerProfile(server, nick, pid)
      .then((snap) => {
        setPlayerSnapshot(snap);
        setConfig((prev) => ({
          ...prev,
          player_name: snap.name,
          player_id: snap.player_id,
          player_main_weapon:
            snap.latest_equipment.MainHand?.Type ?? prev.player_main_weapon,
        }));
      })
      .catch(() => {
        /* stay quiet when offline */
      });
  }, [bootstrapping, hasVerifiedPlayer, playerSnapshot, config]);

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
    void handleSaveConfig({ ...config, active_server: server });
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
      setPlayerSnapshot(snap);
      setConfig((prev) => {
        const switched = prev.player_id !== snap.player_id;
        const nextAvatars = { ...(prev.player_avatars ?? {}) };
        const prevKey = normalizeAvatarKey(prev.player_name);
        if (prevKey && prev.player_avatar && !nextAvatars[prevKey]) {
          nextAvatars[prevKey] = prev.player_avatar;
        }
        const nextKey = normalizeAvatarKey(snap.name);
        const scopedAvatar = nextKey ? (nextAvatars[nextKey] ?? null) : null;
        return {
          ...prev,
          active_server: server,
          player_name: snap.name,
          player_id: snap.player_id,
          player_avatar: scopedAvatar,
          player_avatars: nextAvatars,
          player_main_weapon:
            snap.latest_equipment.MainHand?.Type ??
            (switched ? null : prev.player_main_weapon),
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

  const activeServer = config.active_server;

  return (
    <div className="relative flex h-screen w-screen overflow-hidden bg-[#050506] text-[#FAFAFA]">
      {/* Global Klementine-style Living Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        <img
          src={albionBg}
          alt=""
          className="h-full w-full scale-105 object-cover object-center blur-[7px] saturate-[1.1]"
        />
        <div className="absolute inset-0 bg-gradient-to-br from-[#050506]/86 via-[#08080A]/82 to-[#050506]/88" />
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
            <PandoraShieldMark size={52} />
          </div>
        </div>
      ) : !hasVerifiedPlayer ? (
        <WelcomeGate
          language={config.language}
          initialServer={activeServer}
          initialNick={config.player_name}
          verifying={syncingPlayer}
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
                  playerName={playerSnapshot?.name ?? config.player_name ?? null}
                  onNotify={notify}
                />
              )}
              {activeTab === "regears" && (
                <RegearsView
                  language={config.language}
                  activeProfile={activeProfile}
                  playerSnapshot={playerSnapshot}
                  server={activeServer}
                  onNotify={notify}
                />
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
        <div className="wl-animate-toast fixed right-6 bottom-6 z-50 rounded-xl border border-white/[0.14] bg-[#111113]/90 px-4 py-2.5 text-[13.5px] font-medium text-[#FAFAFA] shadow-2xl backdrop-blur-md">
          {toast}
        </div>
      )}
    </div>
  );
}
