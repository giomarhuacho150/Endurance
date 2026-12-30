import type { ActivityProfile, AlbionServer, Language } from "../types/pandora";

export function formatSilver(amount: number, lang: Language): string {
  const safe = Math.trunc(Number.isFinite(amount) ? amount : 0);
  const sign = safe < 0 ? "-" : "";
  const sep = lang === "es" ? "." : ",";
  const digits = Math.abs(safe).toString();
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, sep)}`;
}

export function formatCompactSilver(amount: number, lang?: Language): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const sign = safe < 0 ? "-" : "";
  const decimalSep = lang === "es" ? "," : ".";
  const fmt = (val: number, maxDecimals: number) =>
    val
      .toFixed(maxDecimals)
      .replace(/\.?0+$/, "")
      .replace(".", decimalSep);

  if (abs >= 1_000_000_000) return `${sign}${fmt(abs / 1_000_000_000, 1)}B`;
  if (abs >= 1_000_000) return `${sign}${fmt(abs / 1_000_000, 1)}M`;
  if (abs >= 1_000) return `${sign}${fmt(abs / 1_000, 1)}K`;
  return `${sign}${Math.trunc(abs)}`;
}

const MONTHS_ES = [
  "Ene",
  "Feb",
  "Mar",
  "Abr",
  "May",
  "Jun",
  "Jul",
  "Ago",
  "Sep",
  "Oct",
  "Nov",
  "Dic",
] as const;

const MONTHS_EN = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const WEEKDAYS_ES = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"] as const;
const WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function parseUtcDate(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("0001")) return null;

  const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const dt = new Date(
      Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])),
    );
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  let normalized = trimmed.replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)) {
    normalized += ":00";
  }
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) {
    normalized += "Z";
  }
  const dt = new Date(normalized);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function formatExactUtcTooltip(
  raw: string | null | undefined,
): string | undefined {
  const dt = parseUtcDate(raw);
  if (!dt) return undefined;
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  const hh = String(dt.getUTCHours()).padStart(2, "0");
  const mm = String(dt.getUTCMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm} UTC`;
}

export function formatHumanTimestamp(
  raw: string | null | undefined,
  lang: Language,
  nowDate = new Date(),
): { label: string; exactUtc?: string } {
  const dt = parseUtcDate(raw);
  if (!dt) return { label: "—" };

  const exactUtc = formatExactUtcTooltip(raw);
  const diffMs = nowDate.getTime() - dt.getTime();
  const diffMins = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMs / 3_600_000);

  if (diffMs >= -120_000 && diffMs < 60_000) {
    return {
      label: lang === "es" ? "Ahora" : "Just now",
      exactUtc,
    };
  }

  if (diffMins >= 1 && diffMins < 60) {
    return {
      label: lang === "es" ? `Hace ${diffMins} min` : `${diffMins}m ago`,
      exactUtc,
    };
  }

  if (diffHours >= 1 && diffHours < 6) {
    return {
      label: lang === "es" ? `Hace ${diffHours} h` : `${diffHours}h ago`,
      exactUtc,
    };
  }

  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  const timePart = `${hh}:${mm}`;

  const todayStart = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const dtDayStart = new Date(
    dt.getFullYear(),
    dt.getMonth(),
    dt.getDate(),
  ).getTime();
  const dayDiff = Math.round((todayStart - dtDayStart) / 86_400_000);

  if (dayDiff === 0) {
    return {
      label: lang === "es" ? `Hoy · ${timePart}` : `Today · ${timePart}`,
      exactUtc,
    };
  }

  if (dayDiff === 1) {
    return {
      label: lang === "es" ? `Ayer · ${timePart}` : `Yesterday · ${timePart}`,
      exactUtc,
    };
  }

  const months = lang === "es" ? MONTHS_ES : MONTHS_EN;
  const mon = months[dt.getMonth()];
  const day = dt.getDate();
  return {
    label:
      lang === "es"
        ? `${day} ${mon} · ${timePart}`
        : `${mon} ${day} · ${timePart}`,
    exactUtc,
  };
}

export function formatHumanChartDate(
  raw: string,
  lang: Language,
  variant: "axis" | "tooltip" = "axis",
  nowDate = new Date(),
): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return trimmed.slice(5, 10);

  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const dt = new Date(year, monthIdx, day);
  if (Number.isNaN(dt.getTime())) return trimmed.slice(5, 10);

  const months = lang === "es" ? MONTHS_ES : MONTHS_EN;
  const weekdays = lang === "es" ? WEEKDAYS_ES : WEEKDAYS_EN;
  const mon = months[dt.getMonth()];
  const shortDate = lang === "es" ? `${day} ${mon}` : `${mon} ${day}`;

  const todayStart = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const dayDiff = Math.round((todayStart - dt.getTime()) / 86_400_000);

  if (dayDiff === 0) {
    if (variant === "axis") return lang === "es" ? "Hoy" : "Today";
    return lang === "es" ? `Hoy · ${shortDate}` : `Today · ${shortDate}`;
  }
  if (dayDiff === 1) {
    if (variant === "axis") return lang === "es" ? "Ayer" : "Yesterday";
    return lang === "es" ? `Ayer · ${shortDate}` : `Yesterday · ${shortDate}`;
  }

  if (variant === "tooltip") {
    const weekday = weekdays[dt.getDay()];
    return `${weekday}, ${shortDate}`;
  }
  return shortDate;
}

export function formatCompactFame(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const sign = safe < 0 ? "-" : "";
  if (abs >= 1_000_000_000) {
    return `${sign}${(abs / 1_000_000_000).toFixed(2).replace(/\.?0+$/, "")}B`;
  }
  if (abs >= 1_000_000) {
    return `${sign}${(abs / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  }
  if (abs >= 1_000) {
    return `${sign}${(abs / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  return `${sign}${Math.trunc(abs)}`;
}

export const ACTIVITY_PARTY_CAP: Record<ActivityProfile, number | null> = {
  world_boss: 10,
  avalonian: 20,
  ganking: 10,
  tracking: 7,
  static_dungeon: 10,
  zvz: null,
};

export function defaultPartySizeForActivity(activity: ActivityProfile): number {
  return ACTIVITY_PARTY_CAP[activity] ?? 20;
}

function normalizeForCompare(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function formatSplitDiscordHeader(
  contentTitle: string,
  activity: ActivityProfile,
  lang: Language,
): string {
  const actLabel = activityLabel(activity, lang);
  const cleanTitle = contentTitle.trim();
  if (!cleanTitle) {
    return `**Pandora · ${actLabel}**`;
  }

  const normTitle = normalizeForCompare(cleanTitle);
  const candidates = [
    activityLabel(activity, "es"),
    activityLabel(activity, "en"),
  ];
  if (activity === "zvz") {
    candidates.push("zvz", "cta");
  }

  const alreadyIncluded = candidates.some((cand) => {
    const normCand = normalizeForCompare(cand);
    return normCand.length > 0 && normTitle.includes(normCand);
  });

  if (alreadyIncluded) {
    return `**Pandora · ${cleanTitle}**`;
  }
  return `**Pandora · ${cleanTitle}** (${actLabel})`;
}

export function activityLabel(activity: ActivityProfile, lang: Language): string {
  const labels: Record<ActivityProfile, { es: string; en: string }> = {
    world_boss: { es: "World Boss", en: "World Boss" },
    avalonian: { es: "Avaloniana", en: "Avalonian" },
    ganking: { es: "Gankeo", en: "Ganking" },
    tracking: { es: "Rastreo", en: "Tracking" },
    static_dungeon: { es: "Estática", en: "Static" },
    zvz: { es: "ZvZ / CTA", en: "ZvZ / CTA" },
  };
  return labels[activity][lang];
}

export function activityShortLabel(activity: string): string {
  switch (activity) {
    case "world_boss":
      return "WB";
    case "avalonian":
      return "Ava";
    case "ganking":
      return "Gank";
    case "tracking":
      return "Track";
    case "static_dungeon":
      return "Static";
    case "zvz":
      return "ZvZ";
    default:
      return activity;
  }
}

export function serverLabel(server: AlbionServer, lang: Language): string {
  const map: Record<AlbionServer, { es: string; en: string }> = {
    americas: { es: "América", en: "Americas" },
    europe: { es: "Europa", en: "Europe" },
    asia: { es: "Asia", en: "Asia" },
  };
  return map[server][lang];
}

export function roleLabel(role: string, lang: Language): string {
  const map: Record<string, { es: string; en: string }> = {
    tank: { es: "Tanque", en: "Tank" },
    healer: { es: "Healer", en: "Healer" },
    support: { es: "Soporte", en: "Support" },
    melee_dps: { es: "DPS Melee", en: "Melee DPS" },
    ranged_dps: { es: "DPS Rango", en: "Ranged DPS" },
    battlemount: { es: "Montura", en: "Mount" },
    unknown: { es: "Otro", en: "Other" },
  };
  return map[role]?.[lang] ?? role;
}

export function qualityLabel(quality: number, lang: Language): string {
  const map: Record<number, { es: string; en: string }> = {
    0: { es: "Todas", en: "All" },
    1: { es: "Normal", en: "Normal" },
    2: { es: "Bueno", en: "Good" },
    3: { es: "Notable", en: "Outstanding" },
    4: { es: "Sobresaliente", en: "Excellent" },
    5: { es: "Obra maestra", en: "Masterpiece" },
  };
  return map[quality]?.[lang] ?? String(quality);
}

export function qualityShortLabel(quality: number, lang: Language): string {
  const map: Record<number, { es: string; en: string }> = {
    1: { es: "Normal", en: "Normal" },
    2: { es: "Bueno", en: "Good" },
    3: { es: "Notable", en: "Outst." },
    4: { es: "Sobres.", en: "Excel." },
    5: { es: "Obra M.", en: "Master." },
  };
  return map[quality]?.[lang] ?? "";
}

/**
 * Ensures any error or backend string shown in a toast stays 100% gamer-friendly
 * without exposing technical internals.
 */
export function sanitizeUserMessage(raw: string, lang: Language): string {
  const msg = raw.trim();
  if (!msg) return "";

  const lower = msg.toLowerCase();
  if (/\b(429|rate[ _-]?limit(?:ed|ing)?|too many requests|límite de (consultas|peticiones))\b/.test(lower)) {
    return lang === "es"
      ? "Muchas consultas seguidas. Espera unos segundos."
      : "Too many requests. Please wait a few seconds.";
  }
  if (
    lower.includes("no se encontr") ||
    lower.includes("not found") ||
    lower.includes("ningún jugador")
  ) {
    return lang === "es"
      ? "No encontramos ese personaje en la región elegida. Revisa el nombre o cambia de región."
      : "We couldn't find that character in the selected region. Check the name or switch region.";
  }
  if (
    lower.includes("sqlite") ||
    lower.includes("json") ||
    lower.includes("aodp") ||
    lower.includes("killboard") ||
    /\b(api|serde|io error|invalid type|missing field|unknown variant|invalid digit|expected value|u64|i64|usize)\b/.test(lower) ||
    /at line \d+ column \d+|<(!doctype|html|body)|\.rs:\d+|\/(?:home|users|var|etc|tmp)\/|[a-z]:\\users\\/i.test(msg) ||
    lower.includes("parser") ||
    lower.includes("endpoint") ||
    lower.includes("caché") ||
    lower.includes("cache") ||
    lower.includes("http") ||
    lower.includes("reqwest") ||
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("decoding") ||
    lower.includes("response body") ||
    lower.includes("error sending") ||
    lower.includes("connection") ||
    lower.includes("eof") ||
    lower.includes("dns") ||
    lower.includes("tls")
  ) {
    return lang === "es"
      ? "No se pudo actualizar ahora. Inténtalo de nuevo."
      : "Could not refresh right now. Please try again.";
  }
  return msg;
}

export const TEXT = {
  es: {
    viewError: "No se pudo abrir esta vista",
    reloadView: "Recargar vista",
    returnHome: "Volver a Inicio",
    close: "Cerrar",
    copyAmountError: "No se pudo copiar el importe.",
    browserOpened: "Abierto en tu navegador",
    browserFailed: "No se pudo abrir el navegador.",
    newsPatch: "Parche",
    newsTalk: "Charla con los desarrolladores",
    newsSeason: "Temporada",
    newsEvent: "Evento",
    browserOpening: "Abriendo…",
    newsOpen: "Abrir en la web",
    newsOriginal: "Puedes leer el artículo completo en la publicación original.",
    newsReadFull: "Leer el artículo completo",
    newsSummaryOnly: "Este anuncio solo incluye un breve resumen.",
    newsFullAvailable: "Nota completa disponible en la web oficial",
    newsFullExtras: "Consulta tablas, imágenes y enlaces completos en Albion Online.",
    newsContinue: "Seguir leyendo en albiononline.com",
    newsRead: "Ver artículo",
    newsError: "No se pudieron cargar las noticias en español",
    newsTryAgain: "Vuelve a intentarlo más tarde o consulta el portal oficial.",
    battleLoadMore: "Cargar más",
    battleLoadingMore: "Cargando batallas…",
    battlePageFailed: "No se pudo cargar la siguiente página. Vuelve a intentarlo.",
    battleSaved: "Sin actualizar. Se muestran las batallas guardadas.",
    battleEmpty: "Albion devolvió una lista vacía. Vuelve a intentarlo.",
    battlePartial: "Albion solo devolvió parte de los datos.",
    battleDelayed: "Última batalla publicada en la región",
    battleUnavailable: "Sin conexión con Albion. Se muestran las últimas batallas.",
    battleLoadFailed: "No se pudieron cargar las batallas.",
    navHome: "Inicio",
    navCombatLoot: "CombatLoot",
    navBattles: "Batallas",
    navPvpHistory: "Historial PvP",
    navCombats: "Combates",
    navMarket: "Mercado",
    navMarketplace: "Marketplace",
    navNews: "Noticias",
    navMobileQr: "Móvil QR",
    navAudit: "Cofre",
    navSplits: "Reparto",
    navSettings: "Ajustes",
    activeProfile: "Gremio activo",
    copied: "Copiado",

    // Welcome & Home View
    welcomeTitle: "Tu compañero de Albion Online",
    welcomeSubtitle: "Escribe tu personaje y elige tu región para entrar.",
    welcomeRegionLabel: "Región",
    welcomeCheckingBtn: "Verificando personaje...",
    homeSyncBtn: "Actualizar",
    homeChangePlayer: "Cambiar",
    homeNickPlaceholder: "Nombre de tu personaje",
    homeStartBtn: "Entrar",
    homeNoGuild: "Sin gremio",
    homePvpFame: "Fama PvP",
    homePveFame: "Fama PvE",
    homeFameRatio: "Ratio de Fama",
    homeGuildAlliance: "Gremio / Alianza",
    homeAvgIp: "IP medio",
    homeLiveSessionTitle: "Sesión en vivo",
    homeWaitingAlbion: "Esperando a Albion",
    homeInMatch: "Conectado a Albion",
    homePermNeeded: "Permiso necesario",
    homeDetectionPaused: "Detección pausada",
    homeDungeonsCompleted: "Mazmorras completadas",
    homeSessionSilver: "Plata estimada",
    homeSessionTime: "Tiempo de sesión",
    homeResetSession: "Reiniciar sesión",
    homeChestsTitle: "Cofres abiertos",
    homeLootBagsTitle: "Bolsas de botín",
    homeBagsOpened: "Bolsas abiertas",
    homeBagItems: "Objetos",
    homeRunes: "Runas",
    homeSouls: "Almas",
    homeRelics: "Reliquias",
    homeRecentPickupsTitle: "Recogido recientemente",
    homeHighlightedLootTitle: "Botín destacado",
    homeHighlightedLootEmpty: "Sin drops destacados aún.",
    homeSourceChest: "Cofre",
    homeSourceBag: "Bolsa",
    homeSourcePickup: "Recogido",
    homeTopWeaponsTitle: "Armas más usadas",

    // Combats View
    combatsTitle: "Combates",
    combatsAll: "Todos",
    combatsKills: "Bajas",
    combatsDeaths: "Muertes",

    // Audit View
    auditTitle: "Cofre",
    auditTabImport: "1. Pegar cofre",
    auditTabResults: "2. Revisión",
    loadWbDemo: "Demo",
    chestLogLabel: "Registro del cofre (Ctrl+V)",
    chestLogPlaceholder: "Pega aquí con Ctrl+V el contenido copiado del cofre...",
    multiCallerTitle: "Botín extra",
    addCaller: "Añadir lista",
    importCsvFile: "Importar",
    runAuditBtn: "Comprobar",
    saveAuditBtn: "Guardar",
    sendToSplitsBtn: "Enviar a Reparto",
    depositedValueLabel: "Valor depositado",
    statusAll: "Todos",
    statusMissing: "Faltante",
    statusDeposited: "Depositado",
    statusLostOnDeath: "Perdido",
    statusResolved: "Resuelto",
    chestClearing: "Vaciado de cofre",
    chestWindowPrefix: "Ventana",
    chestAdjustTime: "Ajustar hora",
    chestFullLog: "Todo el registro",
    chestCustomRange: "Rango personalizado",
    markResolved: "Resolver",
    markLostDeath: "Murió",
    suspiciousWithdrawalsTitle: "Retiros sospechosos",
    missingSilverEst: "Faltante est.",

    // Splits View
    splitTitle: "Reparto de botín",
    splitsTabSetup: "1. Datos",
    splitsTabResults: "2. Pagos",
    sessionTitleLabel: "Sesión",
    valuationTabDiscount: "Descuento cofre",
    valuationManualClosed: "Precio cerrado",
    estimatedTabSilver: "Valor estimado",
    tabDiscountPct: "Descuento (%)",
    closedSilver: "Precio cerrado",
    guildTaxPct: "Impuesto gremio (%)",
    taxBaseLabel: "Base impuesto",
    taxAfterExpenses: "Tras gastos",
    taxEffectiveGross: "Total bruto",
    fineDestLabel: "Multas",
    fineDestGuild: "Fondo gremio",
    fineDestParty: "Al grupo",
    priorExpenses: "Gastos previos",
    addExpense: "Añadir gasto",
    participantsTitle: "Participantes",
    addParticipant: "Añadir jugador",
    addScout: "+ Scout",
    calculateSplitBtn: "Calcular",
    saveSplitBtn: "Guardar",
    copyDiscord: "Copiar Discord",
    exportCsv: "Tabla",
    exportJson: "Archivo",
    conservationOk: "Cuadre exacto (0 diferencia)",
    recentSplits: "Repartos guardados",

    // CombatLoot unified
    combatTabSolo: "Individual",
    combatTabParty: "Grupo",
    pasteChestBtn: "Pegar Cofre",
    importLootBtn: "Importar Loot",
    splitLootBtn: "Repartir Loot",
    accumulatedSilver: "Plata acumulada",
    participantsLabel: "Participantes",
    missingLabel: "Faltantes",
    allClearLabel: "Al día",
    colPlayer: "Jugador",
    colDamageHeal: "Daño / Curación",
    colLooted: "Qué looteó",
    colDeposited: "Qué depositó",
    colMissing: "Qué le falta",
    copyTextBtn: "Copiar texto",

    // Market View
    marketTitle: "Mercado",
    marketplaceLocalNote:
      "Los anuncios y ofertas se guardan localmente en este PC hasta que se añada sincronización online.",
    marketEmptyServer: "Sin cotizaciones recientes en este servidor",
    searchItemPlaceholder: "Buscar objeto o recurso...",
    tierLabel: "Tier",
    tierAll: "Todos",
    searchAllTiersHint: "Todos los tiers",
    tierNarrowingPrefix: "Tier",
    qualityLabel: "Calidad",
    qualityAll: "Todas",
    qualityFixedNote: "Calidad fija (Normal)",
    enchantLabel: "Enc.",
    enchantLockedNote: "No encantable (.0)",
    forceRefresh: "Actualizar",
    fetchPricesBtn: "Consultar",
    pinItemBtn: "Fijar",
    unpinItemBtn: "Fijado",
    pinnedStripLabel: "Fijados",
    cheapestSell: "Mejor venta",
    bestBuyOrder: "Mejor compra",
    blackMarket: "Black Market",
    arbitrageEst: "Margen est.",
    cacheMode: "Guardado",
    liveMode: "En vivo",
    rateLimitedPill: "Pausa breve · Datos recientes",

    // Guild Officer Hub View
    guildIdentity: "Gremio",
    searchKillboardGuild: "Buscar",
    syncRosterKillboard: "Actualizar miembros",
    economyRulesTitle: "Reglas de botín",
    regearRulesTitle: "Reglas de regear",
    rosterTitle: "Miembros",
    saveProfileBtn: "Guardar",
    newProfileBtn: "Nuevo",
    exportProfileBtn: "Exportar",
    importProfileBtn: "Importar",
    guildIdLabel: "Código gremio",
    guildNameLabel: "Gremio",
    assistThresholdLabel: "Ayudas mín.",

    // Settings View
    settingsTitle: "Ajustes",
    settingsLanguageTitle: "Idioma",
    clearPriceCacheBtn: "Limpiar precios",
    refreshCatalogBtn: "Actualizar objetos",
    updateNewVersion: "Nueva versión",
    updateNewVersionAvailable: "Nueva versión disponible",
    updateCheckBtn: "Buscar actualizaciones",
    updateChecking: "Buscando actualizaciones…",
    updateUpToDate: "Estás al día",
    updateUnavailable: "No se pudo consultar la última versión. Inténtalo más tarde.",
    updateDismissPill: "Ocultar aviso",
    updateLater: "Más tarde",
    updateChooseOnGitHub: "Elige el instalador para tu sistema en GitHub.",
    updateInstallerReady: "Instalador directo listo para tu sistema.",
    updateDownloadInstaller: "Descargar instalador",
    updateDownloadGitHub: "Descargar en GitHub",
    updateViewGitHub: "Ver en GitHub",
    updateDownloading: "Descargando instalador…",
    updateDownloadedToDownloads: "Guardado en Descargas",
    updateDownloadedToDesktop: "Guardado en el Escritorio",
    updateDownloadedToHome: "Guardado en tu carpeta personal",
    updateDownloadFallback: "No se pudo descargar directo. Abriendo el lanzamiento en GitHub.",
    updateHighlightsHeading: "Novedades de esta versión",
    updateHighlightsEmpty: "Mejoras de rendimiento, estabilidad y correcciones.",
    updateOpenRelease: "Abrir lanzamiento",
    updateDoneHint: "Ejecuta el instalador cuando termines tu sesión.",
  },
  en: {
    viewError: "This view couldn’t open",
    reloadView: "Reload view",
    returnHome: "Back to Home",
    close: "Close",
    copyAmountError: "Could not copy amount.",
    browserOpened: "Opened in your browser",
    browserFailed: "Could not open browser.",
    newsPatch: "Patch notes",
    newsTalk: "Dev talk",
    newsSeason: "Season",
    newsEvent: "Event",
    browserOpening: "Opening…",
    newsOpen: "Open on the web",
    newsOriginal: "Read the full article in the original post.",
    newsReadFull: "Read the full article",
    newsSummaryOnly: "This announcement only includes a short summary.",
    newsFullAvailable: "Full article on the official website",
    newsFullExtras: "See all tables, images and links on Albion Online.",
    newsContinue: "Keep reading on albiononline.com",
    newsRead: "Read article",
    newsError: "Could not load the news in English",
    newsTryAgain: "Try again later or visit the official website.",
    battleLoadMore: "Load more",
    battleLoadingMore: "Loading battles…",
    battlePageFailed: "Could not load the next page. Try again.",
    battleSaved: "Refresh failed. Showing saved battles.",
    battleEmpty: "Albion returned an empty list. Try again.",
    battlePartial: "Only part of the list was available.",
    battleDelayed: "Latest battle published in this region",
    battleUnavailable: "Albion unavailable. Showing saved battles.",
    battleLoadFailed: "Could not load battles.",
    navHome: "Home",
    navCombatLoot: "CombatLoot",
    navBattles: "Battles",
    navPvpHistory: "PvP History",
    navCombats: "Combats",
    navMarket: "Market",
    navMarketplace: "Marketplace",
    navNews: "News",
    navMobileQr: "Mobile QR",
    navAudit: "Chest",
    navSplits: "Loot Split",
    navSettings: "Settings",
    activeProfile: "Active guild",
    copied: "Copied",

    // Welcome & Home View
    welcomeTitle: "Your Albion Online companion",
    welcomeSubtitle: "Enter your character name and choose your region to continue.",
    welcomeRegionLabel: "Region",
    welcomeCheckingBtn: "Checking character...",
    homeSyncBtn: "Refresh",
    homeChangePlayer: "Switch",
    homeNickPlaceholder: "Your character name",
    homeStartBtn: "Enter",
    homeNoGuild: "No guild",
    homePvpFame: "PvP Fame",
    homePveFame: "PvE Fame",
    homeFameRatio: "Fame Ratio",
    homeGuildAlliance: "Guild / Alliance",
    homeAvgIp: "Avg IP",
    homeLiveSessionTitle: "Live session",
    homeWaitingAlbion: "Waiting for Albion",
    homeInMatch: "Connected to Albion",
    homePermNeeded: "Permission needed",
    homeDetectionPaused: "Detection paused",
    homeDungeonsCompleted: "Dungeons completed",
    homeSessionSilver: "Estimated silver",
    homeSessionTime: "Session time",
    homeResetSession: "Reset session",
    homeChestsTitle: "Chests opened",
    homeLootBagsTitle: "Loot bags",
    homeBagsOpened: "Bags opened",
    homeBagItems: "Items",
    homeRunes: "Runes",
    homeSouls: "Souls",
    homeRelics: "Relics",
    homeRecentPickupsTitle: "Recent pickups",
    homeHighlightedLootTitle: "Highlighted loot",
    homeHighlightedLootEmpty: "No notable drops yet.",
    homeSourceChest: "Chest",
    homeSourceBag: "Bag",
    homeSourcePickup: "Pickup",
    homeTopWeaponsTitle: "Most used weapons",

    // Combats View
    combatsTitle: "Combats",
    combatsAll: "All",
    combatsKills: "Kills",
    combatsDeaths: "Deaths",

    // Audit View
    auditTitle: "Chest",
    auditTabImport: "1. Paste chest",
    auditTabResults: "2. Review",
    loadWbDemo: "Demo",
    chestLogLabel: "Chest activity (Ctrl+V)",
    chestLogPlaceholder: "Paste copied guild chest activity here...",
    multiCallerTitle: "Extra loot",
    addCaller: "Add list",
    importCsvFile: "Import",
    runAuditBtn: "Check",
    saveAuditBtn: "Save",
    sendToSplitsBtn: "Send to Split",
    depositedValueLabel: "Deposited value",
    statusAll: "All",
    statusMissing: "Missing",
    statusDeposited: "Deposited",
    statusLostOnDeath: "Lost",
    statusResolved: "Resolved",
    chestClearing: "Chest clearing",
    chestWindowPrefix: "Window",
    chestAdjustTime: "Adjust time",
    chestFullLog: "Full log",
    chestCustomRange: "Custom range",
    markResolved: "Resolve",
    markLostDeath: "Died",
    suspiciousWithdrawalsTitle: "Suspicious withdrawals",
    missingSilverEst: "Est. missing",

    // Splits View
    splitTitle: "Loot Split",
    splitsTabSetup: "1. Setup",
    splitsTabResults: "2. Payouts",
    sessionTitleLabel: "Session",
    valuationTabDiscount: "Tab discount",
    valuationManualClosed: "Closed price",
    estimatedTabSilver: "Estimated value",
    tabDiscountPct: "Discount (%)",
    closedSilver: "Closed price",
    guildTaxPct: "Guild tax (%)",
    taxBaseLabel: "Tax base",
    taxAfterExpenses: "After expenses",
    taxEffectiveGross: "Gross total",
    fineDestLabel: "Fines",
    fineDestGuild: "Guild fund",
    fineDestParty: "To party",
    priorExpenses: "Prior expenses",
    addExpense: "Add expense",
    participantsTitle: "Participants",
    addParticipant: "Add player",
    addScout: "+ Scout",
    calculateSplitBtn: "Calculate",
    saveSplitBtn: "Save",
    copyDiscord: "Copy Discord",
    exportCsv: "Table",
    exportJson: "File",
    conservationOk: "Exact balance (0 diff)",
    recentSplits: "Saved splits",

    // CombatLoot unified
    combatTabSolo: "Individual",
    combatTabParty: "Party",
    pasteChestBtn: "Paste Chest",
    importLootBtn: "Import Loot",
    splitLootBtn: "Split Loot",
    accumulatedSilver: "Total silver",
    participantsLabel: "Participants",
    missingLabel: "Missing",
    allClearLabel: "All clear",
    colPlayer: "Player",
    colDamageHeal: "Damage / Healing",
    colLooted: "Looted",
    colDeposited: "Deposited",
    colMissing: "Missing",
    copyTextBtn: "Copy text",

    // Market View
    marketTitle: "Market",
    marketplaceLocalNote:
      "Listings and offers are currently saved locally on this PC until online sync is added.",
    marketEmptyServer: "No recent quotes on this server",
    searchItemPlaceholder: "Search item or resource...",
    tierLabel: "Tier",
    tierAll: "All",
    searchAllTiersHint: "All tiers",
    tierNarrowingPrefix: "Tier",
    qualityLabel: "Quality",
    qualityAll: "All",
    qualityFixedNote: "Fixed quality (Normal)",
    enchantLabel: "Ench.",
    enchantLockedNote: "Not enchantable (.0)",
    forceRefresh: "Refresh",
    fetchPricesBtn: "Check",
    pinItemBtn: "Pin",
    unpinItemBtn: "Pinned",
    pinnedStripLabel: "Pinned",
    cheapestSell: "Best sell",
    bestBuyOrder: "Best buy",
    blackMarket: "Black Market",
    arbitrageEst: "Est. margin",
    cacheMode: "Saved",
    liveMode: "Live",
    rateLimitedPill: "Brief pause · Recent prices",

    // Guild Officer Hub View
    guildIdentity: "Guild",
    searchKillboardGuild: "Search",
    syncRosterKillboard: "Refresh members",
    economyRulesTitle: "Loot rules",
    regearRulesTitle: "Regear rules",
    rosterTitle: "Members",
    saveProfileBtn: "Save",
    newProfileBtn: "New",
    exportProfileBtn: "Export",
    importProfileBtn: "Import",
    guildIdLabel: "Guild code",
    guildNameLabel: "Guild",
    assistThresholdLabel: "Min assists",

    // Settings View
    settingsTitle: "Settings",
    settingsLanguageTitle: "Language",
    clearPriceCacheBtn: "Clear prices",
    refreshCatalogBtn: "Update items",
    updateNewVersion: "New version",
    updateNewVersionAvailable: "New version available",
    updateCheckBtn: "Check for updates",
    updateChecking: "Checking for updates…",
    updateUpToDate: "You're up to date",
    updateUnavailable: "Could not check the latest release. Try again later.",
    updateDismissPill: "Dismiss update",
    updateLater: "Later",
    updateChooseOnGitHub: "Choose the installer for your system on GitHub.",
    updateInstallerReady: "Direct installer ready for your system.",
    updateDownloadInstaller: "Download installer",
    updateDownloadGitHub: "Download on GitHub",
    updateViewGitHub: "View on GitHub",
    updateDownloading: "Downloading installer…",
    updateDownloadedToDownloads: "Saved to Downloads",
    updateDownloadedToDesktop: "Saved to Desktop",
    updateDownloadedToHome: "Saved to your home folder",
    updateDownloadFallback: "Direct download failed. Opening the release page on GitHub.",
    updateHighlightsHeading: "What's new in this release",
    updateHighlightsEmpty: "Performance, stability improvements, and bug fixes.",
    updateOpenRelease: "Open release",
    updateDoneHint: "Run the installer whenever you finish your session.",
  },
} as const;
