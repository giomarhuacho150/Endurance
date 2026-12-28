import { BannerArt } from "./components/BannerArt";
import { useShellShortcuts } from "./lib/shortcuts";
import { Activity, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AvatarPickerModal } from "./components/AvatarPickerModal";
import { MarketplaceBoard } from "./components/MarketplaceBoard";
import { ServerSelectorModal } from "./components/ServerSelectorModal";
import {
  PandoraShieldMark,
  TopNav,
  type ActiveTab,
} from "./components/TopNav";
import { WelcomeGate } from "./components/WelcomeGate";
import {
  normalizeAvatarKey,
  resolveCustomPlayerAvatar,
  resolvePlayerAvatar,
  resolvePlayerAvatarFrame,
  saveLocalAvatarFrame,
} from "./lib/avatar";
import { formatCompactSilver, sanitizeUserMessage, serverLabel } from "./lib/i18n";
import {
  loadNotifications,
  pushNotification,
  saveNotifications,
  type AppNotification,
  type NotificationCategory,
} from "./lib/notifications";
import {
  loadPlayerShowcase,
  resolveBannerUrl,
  subscribeShowcaseChange,
} from "./lib/profileShowcase";
import {
  loadSavedProfiles,
  mergeProfilesFromConfig,
  removeSavedProfile,
  upsertSavedProfile,
  type SavedPlayerProfile,
} from "./lib/savedProfiles";
import {
  recordSessionPace,
  subscribeCombatLootUpdates,
  subscribeListenerStatus,
  subscribeLiveSessionUpdates,
} from "./lib/session";
import { api } from "./lib/tauri";
import { observeParty } from "./lib/partyAudit";
import type {
  AlbionServer,
  AppConfig,
  AvatarFrameId,
  GuildProfile,
  Language,
  ListenerConnectionState,
  PlayerProfileSnapshot,
  RegionPlayerSession,
} from "./types/pandora";
import { CombatLootView } from "./views/CombatLootView";
import { BattlesView } from "./views/BattlesView";
import { HomeView } from "./views/HomeView";
import { MarketView } from "./views/MarketView";
import { MobileQrView } from "./views/MobileQrView";
import { NewsView } from "./views/NewsView";
import { SettingsView } from "./views/SettingsView";

// Reuse reconciled lists on return. Activity disconnects effects while hidden.
const BattleWorkspace = memo(BattlesView);
const MarketWorkspace = memo(MarketView);
const NewsWorkspace = memo(NewsView);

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
  player_avatar_frames: {},
  region_sessions: {},
  live_capture_enabled: true,
  capture_adapter: null,
  capture_debug_log: false,
};

const SILVER_MILESTONES = [500_000, 1_000_000, 5_000_000, 10_000_000] as const;

export interface SyncPlayerResult {
  ok: boolean;
  error?: string;
}

export default function App() {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [showProfileGate, setShowProfileGate] = useState(true);
  const [gateInitialStep, setGateInitialStep] = useState<"server" | "profiles">(
    "server",
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>("home");
  const [config, setConfig] = useState<AppConfig>(FALLBACK_CONFIG);
  const [activeProfile, setActiveProfile] = useState<GuildProfile | null>(null);
  const [regionSnapshots, setRegionSnapshots] = useState<
    Record<string, PlayerProfileSnapshot>
  >({});
  const [savedProfiles, setSavedProfiles] = useState<SavedPlayerProfile[]>(() =>
    loadSavedProfiles(),
  );
  const [syncingPlayer, setSyncingPlayer] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Global overlays
  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [showcaseRevision, setShowcaseRevision] = useState(0);
  const [captureGuideNonce, setCaptureGuideNonce] = useState(0);

  // Meaningful player alerts bell feed
  const [notifications, setNotifications] = useState<AppNotification[]>(() =>
    loadNotifications(),
  );

  const autoRefreshedKeysRef = useRef<Set<string>>(new Set());
  const prevListenerStateRef = useRef<ListenerConnectionState | null>(null);
  const lastLootMilestoneRef = useRef<{
    silverMilestone: number;
    topHighlightId: string | null;
  }>({
    silverMilestone: 0,
    topHighlightId: null,
  });

  const addNotification = useCallback(
    (entry: {
      category: NotificationCategory;
      title: string;
      body: string;
      targetTab?: ActiveTab;
      dedupeKey?: string;
    }) => {
      setNotifications((prev) => pushNotification(prev, entry));
    },
    [],
  );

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
      if (
        payload.player_snapshot &&
        !nextSnaps[payload.player_snapshot.server]
      ) {
        nextSnaps[payload.player_snapshot.server] = payload.player_snapshot;
      }
      setRegionSnapshots(nextSnaps);
      setSavedProfiles((prev) =>
        mergeProfilesFromConfig(prev, payload.config, nextSnaps),
      );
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

  const activeShowcasePlayerName =
    playerSnapshot?.name ?? activePlayerName ?? null;

  useEffect(() => {
    return subscribeShowcaseChange(() => {
      setShowcaseRevision((n) => n + 1);
    });
  }, []);

  const globalAmbientBannerUrl = useMemo(() => {
    void showcaseRevision;
    if (!hasVerifiedPlayer || !activeShowcasePlayerName) return null;
    return resolveBannerUrl(loadPlayerShowcase(activeShowcasePlayerName));
  }, [hasVerifiedPlayer, activeShowcasePlayerName, showcaseRevision]);

  // CombatLoot already listens while open. Elsewhere, retain only the party
  // history needed for time-window audits without rerendering the shell.
  const inCombatLoot = activeTab === "combatloot";
  useEffect(() => {
    if (inCombatLoot) return;
    let active = true;
    const stop = subscribeCombatLootUpdates((next) => {
      if (active) observeParty(next);
    });
    return () => {
      active = false;
      void stop.then((unsubscribe) => unsubscribe());
    };
  }, [inCombatLoot]);

  // Subscribe to genuinely meaningful player alerts only:
  // Albion live session connected/disconnected & high-value loot drop milestones.
  useEffect(() => {
    let active = true;
    const isEs = config.language === "es";

    api
      .getListenerStatus()
      .then((st) => {
        if (!active) return;
        prevListenerStateRef.current = st.state;
      })
      .catch(() => {
        /* outside Tauri */
      });

    let unlistenStatus = () => {};
    void subscribeListenerStatus((st) => {
      if (!active) return;
      const prev = prevListenerStateRef.current;
      prevListenerStateRef.current = st.state;
      if (prev === null || prev === st.state) return;

      if (st.state === "connected") {
        addNotification({
          category: "capture",
          dedupeKey: "udp-connected",
          title: isEs ? "Albion Online conectado" : "Albion Online connected",
          body: isEs
            ? "Sesión en vivo detectada en CombatLoot."
            : "Live session detected in CombatLoot.",
          targetTab: "combatloot",
        });
      } else if (prev === "connected" && st.state === "waiting") {
        addNotification({
          category: "capture",
          dedupeKey: "udp-disconnected",
          title: isEs ? "Albion desconectado" : "Albion disconnected",
          body: isEs
            ? "La sesión en vivo quedó en espera."
            : "Live session returned to standby.",
          targetTab: "combatloot",
        });
      }
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlistenStatus = fn;
      }
    });

    let unlistenSession = () => {};
    void subscribeLiveSessionUpdates((session) => {
      if (!active) return;
      recordSessionPace(session);
      const tracker = lastLootMilestoneRef.current;

      for (const milestone of SILVER_MILESTONES) {
        if (
          session.estimatedSilver >= milestone &&
          tracker.silverMilestone < milestone
        ) {
          tracker.silverMilestone = milestone;
          addNotification({
            category: "loot",
            dedupeKey: `silver-${milestone}`,
            title: isEs
              ? `Hito de botín: ${formatCompactSilver(milestone, config.language)} plata`
              : `Loot milestone: ${formatCompactSilver(milestone, config.language)} silver`,
            body: isEs
              ? "Tu sesión superó un nuevo umbral de plata estimada."
              : "Your session crossed a new estimated silver milestone.",
            targetTab: "combatloot",
          });
        }
      }

      const topDrop = session.highlightedLoot[0];
      if (
        topDrop &&
        topDrop.id !== tracker.topHighlightId &&
        topDrop.estimatedSilver >= 500_000
      ) {
        tracker.topHighlightId = topDrop.id;
        const dropName = isEs ? topDrop.nameEs : topDrop.nameEn;
        addNotification({
          category: "loot",
          dedupeKey: `drop-${topDrop.id}`,
          title: isEs ? "Botín valioso recogido" : "High-value drop",
          body: `${dropName} (~${formatCompactSilver(topDrop.estimatedSilver, config.language)})`,
          targetTab: "combatloot",
        });
      }
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlistenSession = fn;
      }
    });

    return () => {
      active = false;
      unlistenStatus();
      unlistenSession();
    };
  }, [config.language, addNotification]);

  const handlePartyAuditReady = useCallback(
    (summary: { totalPlayers: number; missingPlayers: number }) => {
      const isEs = config.language === "es";
      addNotification({
        category: "audit",
        dedupeKey: `party-audit-${summary.totalPlayers}-${summary.missingPlayers}`,
        title: isEs
          ? "Revisión de botín de grupo lista"
          : "Party loot audit ready",
        body:
          summary.missingPlayers > 0
            ? isEs
              ? `${summary.missingPlayers} de ${summary.totalPlayers} jugadores con objetos pendientes.`
              : `${summary.missingPlayers} of ${summary.totalPlayers} players have missing items.`
            : isEs
              ? `${summary.totalPlayers} jugadores al día en el cofre.`
              : `All ${summary.totalPlayers} players accounted for in the chest.`,
        targetTab: "combatloot",
      });
    },
    [config.language, addNotification],
  );

  // Silently refresh cached player profile once per (server, player_id) if cache is missing or lacks PvE/PvP valuations.
  useEffect(() => {
    if (
      bootstrapping ||
      showProfileGate ||
      !hasVerifiedPlayer ||
      !activePlayerId ||
      !activePlayerName
    ) {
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
    const missingVictimInventoryField = Boolean(
      playerSnapshot &&
        playerSnapshot.combats.length > 0 &&
        playerSnapshot.combats.some((c) => !Array.isArray(c.victim_inventory)),
    );
    const staleSchemaVersion = Boolean(
      playerSnapshot && (playerSnapshot.schema_version ?? 0) < 3,
    );
    const needsRefresh =
      !playerSnapshot ||
      playerSnapshot.player_id !== activePlayerId ||
      typeof playerSnapshot.pve_fame !== "number" ||
      (playerSnapshot.pve_fame === 0 && playerSnapshot.kill_fame > 0) ||
      missingPvpValuation ||
      missingVictimInventoryField ||
      staleSchemaVersion;
    if (!needsRefresh) return;

    autoRefreshedKeysRef.current.add(refreshKey);
    const server = activeServer;
    const nick = activePlayerName;
    const pid = activePlayerId;

    api
      .syncPlayerProfile(server, nick, pid)
      .then((snap) => {
        setRegionSnapshots((prev) => ({ ...prev, [server]: snap }));
        setSavedProfiles((prev) =>
          upsertSavedProfile(prev, {
            server,
            playerId: snap.player_id,
            playerName: snap.name,
            guildName: snap.guild_name,
            allianceName: snap.alliance_name,
            mainWeaponId: snap.latest_equipment.MainHand?.Type ?? null,
            killFame: snap.kill_fame,
            lastUsedAtMs: Date.now(),
          }),
        );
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
    showProfileGate,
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

  function handleSelectGateServer(server: AlbionServer) {
    if (server === config.active_server) return;
    const targetSession = (config.region_sessions ?? {})[server] ?? null;
    const nextAvatar = targetSession
      ? resolveCustomPlayerAvatar(config, targetSession.player_name)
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

  function handleChangeServer(server: AlbionServer) {
    if (server === config.active_server) return;
    const targetSession = (config.region_sessions ?? {})[server] ?? null;
    const nextAvatar = targetSession
      ? resolveCustomPlayerAvatar(config, targetSession.player_name)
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

    // If inside the client and switching to a region with no linked character, open Profile Gate directly on that server's picker
    if (!showProfileGate && !targetSession) {
      setGateInitialStep("profiles");
      setShowProfileGate(true);
    }

    notify(
      config.language === "es"
        ? `Servidor activo: ${serverLabel(server, config.language)}`
        : `Active server: ${serverLabel(server, config.language)}`,
    );
  }

  async function handleUpdatePlayerAvatar(
    playerName: string,
    avatarValue: string | null,
  ) {
    const key = normalizeAvatarKey(playerName);
    if (!key) return;
    const nextAvatars = { ...(config.player_avatars ?? {}) };
    if (avatarValue) {
      nextAvatars[key] = avatarValue;
    } else {
      delete nextAvatars[key];
    }
    const isCurrentActive =
      normalizeAvatarKey(activePlayerName) === key;
    await handleSaveConfig({
      ...config,
      player_avatar: isCurrentActive ? avatarValue : config.player_avatar,
      player_avatars: nextAvatars,
    });
    notify(
      avatarValue
        ? config.language === "es"
          ? "Avatar actualizado."
          : "Avatar updated."
        : config.language === "es"
          ? "Retrato por defecto restaurado."
          : "Default portrait restored.",
    );
  }

  async function handleUpdatePlayerAvatarFrame(
    playerName: string,
    frame: AvatarFrameId,
  ) {
    const key = normalizeAvatarKey(playerName);
    if (!key) return;
    saveLocalAvatarFrame(playerName, frame);
    const nextFrames = { ...(config.player_avatar_frames ?? {}) };
    if (frame === "none") {
      delete nextFrames[key];
    } else {
      nextFrames[key] = frame;
    }
    await handleSaveConfig({
      ...config,
      player_avatar_frames: nextFrames,
    });
  }

  async function handleEnterSavedProfile(profile: SavedPlayerProfile) {
    const nextSessions = { ...(config.region_sessions ?? {}) };
    nextSessions[profile.server] = {
      player_name: profile.playerName,
      player_id: profile.playerId,
      player_main_weapon: profile.mainWeaponId,
    };
    const scopedAvatar = resolveCustomPlayerAvatar(config, profile.playerName);
    const nextConfig: AppConfig = {
      ...config,
      active_server: profile.server,
      player_name: profile.playerName,
      player_id: profile.playerId,
      player_main_weapon: profile.mainWeaponId,
      player_avatar: scopedAvatar,
      region_sessions: nextSessions,
    };

    setSavedProfiles((prev) =>
      upsertSavedProfile(prev, {
        ...profile,
        lastUsedAtMs: Date.now(),
      }),
    );

    await handleSaveConfig(nextConfig);
    setActiveTab("home");
    setShowProfileGate(false);

    // Trigger silent background sync if snapshot doesn't match this player yet
    const existingSnap = regionSnapshots[profile.server];
    if (!existingSnap || existingSnap.player_id !== profile.playerId) {
      void handleSyncPlayer(
        profile.server,
        profile.playerName,
        profile.playerId,
        { silentErrorToast: true },
      );
    }
  }

  function handleRemoveSavedProfile(profile: SavedPlayerProfile) {
    setSavedProfiles((prev) => removeSavedProfile(prev, profile.key));
    const currentRegionSession = config.region_sessions?.[profile.server];
    if (currentRegionSession?.player_id === profile.playerId) {
      const nextSessions = { ...(config.region_sessions ?? {}) };
      delete nextSessions[profile.server];
      const nextConfig: AppConfig = {
        ...config,
        region_sessions: nextSessions,
        ...(config.active_server === profile.server
          ? {
              player_name: null,
              player_id: null,
              player_main_weapon: null,
              player_avatar: null,
            }
          : {}),
      };
      setConfig(nextConfig);
      void api.logoutRegion(profile.server).catch(() => {
        /* ignore */
      });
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
      setSavedProfiles((prev) =>
        upsertSavedProfile(prev, {
          server,
          playerId: snap.player_id,
          playerName: snap.name,
          guildName: snap.guild_name,
          allianceName: snap.alliance_name,
          mainWeaponId: snap.latest_equipment.MainHand?.Type ?? null,
          killFame: snap.kill_fame,
          lastUsedAtMs: Date.now(),
        }),
      );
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
          (sameRegionPlayer
            ? (prevRegionSession?.player_main_weapon ?? null)
            : null);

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
      setShowProfileGate(false);
      setActiveTab((prev) => (showProfileGate ? "home" : prev));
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

  async function handleVerifyNewWelcomePlayer(
    server: AlbionServer,
    nick: string,
  ): Promise<SyncPlayerResult> {
    return handleSyncPlayer(server, nick, null, { silentErrorToast: true });
  }

  const handleMarkNotificationRead = useCallback((id: string) => {
    setNotifications((prev) => {
      const next = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
      saveNotifications(next);
      return next;
    });
  }, []);

  const handleMarkAllNotificationsRead = useCallback(() => {
    setNotifications((prev) => {
      const next = prev.map((n) => ({ ...n, read: true }));
      saveNotifications(next);
      return next;
    });
  }, []);

  const handleClearNotifications = useCallback(() => {
    setNotifications([]);
    saveNotifications([]);
  }, []);

  const handleOpenServerSelector = useCallback(
    () => setServerModalOpen(true),
    [],
  );
  const handleOpenAvatarPicker = useCallback(
    () => setAvatarPickerOpen(true),
    [],
  );
  const handleSwitchAccount = useCallback(() => {
    setGateInitialStep("profiles");
    setShowProfileGate(true);
  }, []);
  const handleOpenCaptureSettings = useCallback(() => {
    setCaptureGuideNonce((n) => n + 1);
    setActiveTab("settings");
  }, []);

  const gateVisible = showProfileGate || !hasVerifiedPlayer;
  useShellShortcuts(!gateVisible && !bootstrapping, activeTab, setActiveTab);
  const showAmbientWallpaper =
    !bootstrapping && !gateVisible && Boolean(globalAmbientBannerUrl);

  return (
    <div className="relative isolate flex h-screen w-screen flex-col overflow-hidden bg-[#09090B] text-zinc-100">
      {/* Single static GPU-composited global ambient profile wallpaper across all views */}
      {showAmbientWallpaper && globalAmbientBannerUrl && (
        <div
          aria-hidden="true"
          className="wl-ambient-backdrop pointer-events-none fixed inset-0 -z-10 overflow-hidden"
        >
          <div className="wl-ambient-backdrop-img absolute inset-0">
            <BannerArt src={globalAmbientBannerUrl} />
          </div>
          <div
            className="absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, rgba(9,9,11,0.88) 0%, rgba(9,9,11,0.90) 48%, rgba(9,9,11,0.92) 100%)",
            }}
          />
        </div>
      )}

      {bootstrapping ? (
        <div className="relative z-10 flex h-full w-full items-center justify-center">
          <div className="wl-animate-fade">
            <PandoraShieldMark size={56} />
          </div>
        </div>
      ) : gateVisible ? (
        <WelcomeGate
          language={config.language}
          config={config}
          activeServer={activeServer}
          initialStep={gateInitialStep}
          savedProfiles={savedProfiles}
          verifying={syncingPlayer}
          onSelectServer={handleSelectGateServer}
          onEnterSavedProfile={handleEnterSavedProfile}
          onVerifyNewPlayer={handleVerifyNewWelcomePlayer}
          onRemoveSavedProfile={handleRemoveSavedProfile}
        />
      ) : (
        <>
          <TopNav
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            language={config.language}
            activeServer={activeServer}
            config={config}
            playerSnapshot={playerSnapshot}
            notifications={notifications}
            onMarkNotificationRead={handleMarkNotificationRead}
            onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
            onClearNotifications={handleClearNotifications}
            onOpenServerSelector={handleOpenServerSelector}
            onOpenAvatarPicker={handleOpenAvatarPicker}
            onSwitchAccount={handleSwitchAccount}
          />

          <main className="relative z-10 flex flex-1 flex-col overflow-y-auto bg-transparent">
            <div className="w-full flex-1 px-5 pt-5 pb-8 xl:px-7">
              {activeTab === "home" && (
                <HomeView
                  language={config.language}
                  config={config}
                  activeServer={activeServer}
                  playerSnapshot={playerSnapshot}
                  syncingPlayer={syncingPlayer}
                  onSyncPlayer={handleSyncPlayer}
                  onOpenAvatarPicker={handleOpenAvatarPicker}
                  onNotify={notify}
                />
              )}
              {activeTab === "combatloot" && (
                <CombatLootView
                  language={config.language}
                  server={activeServer}
                  activeProfile={activeProfile}
                  playerSnapshot={playerSnapshot}
                  onOpenSettings={handleOpenCaptureSettings}
                  onAuditReady={handlePartyAuditReady}
                  onNotify={notify}
                />
              )}
              <Activity mode={activeTab === "battles" ? "visible" : "hidden"}>
                <BattleWorkspace
                  key={activeServer + ":" + activePlayerId + ":" + playerSnapshot?.guild_id}
                  language={config.language}
                  server={activeServer}
                  playerSnapshot={playerSnapshot}
                />
              </Activity>
              <Activity mode={activeTab === "market" ? "visible" : "hidden"}>
                <MarketWorkspace
                  key={activeServer}
                  language={config.language}
                  server={activeServer}
                  onNotify={notify}
                />
              </Activity>
              {activeTab === "marketplace" && (
                <MarketplaceBoard
                  language={config.language}
                  server={activeServer}
                  playerName={playerSnapshot?.name ?? activePlayerName ?? null}
                  onNotify={notify}
                />
              )}
              <Activity mode={activeTab === "news" ? "visible" : "hidden"}>
                <NewsWorkspace key={config.language} language={config.language} />
              </Activity>
              {activeTab === "mobileqr" && (
                <MobileQrView language={config.language} onNotify={notify} />
              )}
              {activeTab === "settings" && (
                <SettingsView
                  config={config}
                  playerSnapshot={playerSnapshot}
                  openCaptureGuideNonce={captureGuideNonce}
                  onChangeLanguage={handleChangeLanguage}
                  onSaveConfig={handleSaveConfig}
                  onOpenAvatarPicker={handleOpenAvatarPicker}
                  onNotify={notify}
                />
              )}
            </div>
          </main>
        </>
      )}

      {/* Slanted Server Selector Overlay (available in both Gate and Client) */}
      <ServerSelectorModal
        open={serverModalOpen}
        language={config.language}
        activeServer={activeServer}
        regionSessions={regionSessions}
        onSelectServer={handleChangeServer}
        onClose={() => setServerModalOpen(false)}
      />

      {/* Global Avatar Picker Modal for Active Player */}
      {activePlayerName && (
        <AvatarPickerModal
          open={avatarPickerOpen}
          language={config.language}
          playerName={activePlayerName}
          currentAvatar={resolvePlayerAvatar(config, activePlayerName)}
          currentFrame={resolvePlayerAvatarFrame(config, activePlayerName)}
          hasCustomSelection={Boolean(
            resolveCustomPlayerAvatar(config, activePlayerName),
          )}
          onSelectAvatar={(val) =>
            handleUpdatePlayerAvatar(activePlayerName, val)
          }
          onSelectFrame={(frame) =>
            handleUpdatePlayerAvatarFrame(activePlayerName, frame)
          }
          onClose={() => setAvatarPickerOpen(false)}
        />
      )}

      {toast && (
        <div className="wl-animate-toast fixed right-6 bottom-6 z-50 rounded-lg border border-white/[0.12] bg-[#161619]/96 px-4 py-2.5 text-[13px] font-medium text-zinc-100 shadow-[0_14px_34px_rgba(0,0,0,0.7)]">
          {toast}
        </div>
      )}
    </div>
  );
}
