import type { ActivityProfile, AlbionServer, Language } from "../types/endurance";

export function formatSilver(amount: number, lang: Language): string {
  const safe = Math.trunc(Number.isFinite(amount) ? amount : 0);
  const sign = safe < 0 ? "-" : "";
  const sep = lang === "es" ? "." : ",";
  const digits = Math.abs(safe).toString();
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, sep)}`;
}

export function formatCompactSilver(amount: number, lang?: Language, keepDecimal = false): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const sign = safe < 0 ? "-" : "";
  const decimalSep = lang === "es" ? "," : ".";
  const fmt = (value: number) => {
    const fixed = value.toFixed(1);
    return (keepDecimal ? fixed : fixed.replace(/\.0$/, "")).replace(".", decimalSep);
  };

  if (abs >= 1_000_000_000) return `${sign}${fmt(abs / 1_000_000_000)}B`;
  if (abs >= 1_000_000) return `${sign}${fmt(abs / 1_000_000)}M`;
  if (abs >= 1_000) return `${sign}${fmt(abs / 1_000)}K`;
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
    return `**Endurance · ${actLabel}**`;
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
    return `**Endurance · ${cleanTitle}**`;
  }
  return `**Endurance · ${cleanTitle}** (${actLabel})`;
}

export function activityLabel(activity: ActivityProfile, lang: Language): string {
  const labels: Record<ActivityProfile, { es: string; en: string }> = {
    world_boss: { es: "World Boss", en: "World Boss" },
    avalonian: { es: "Mazmorras Avalonianas", en: "Avalonian Dungeons" },
    ganking: { es: "Gankeo", en: "Ganking" },
    tracking: { es: "Rastreo", en: "Tracking" },
    static_dungeon: { es: "Estática", en: "Static" },
    castles: { es: "Castillos / Roaming", en: "Castles / Roaming" },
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
    case "castles":
      return "Roaming";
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

// Loot omitted by the market index. Also used for pre-localization saved sessions.
export const LOOT_NAMES: Readonly<Record<string, Record<Language, string>>> = {
  T5_MOUNT_COUGAR_KEEPER: { es: "Garrapresta", en: "Swiftclaw" },
  T6_MOUNT_DIREWOLF: { es: "Huargo", en: "Direwolf" },
  OVERGIVENTOMEMETA: { es: "Tomo", en: "Tome" },
  TREASURE_KNOWLEDGE_RARITY1: { es: "Pergamino corrompido", en: "Corrupted Scroll" },
  TREASURE_KNOWLEDGE_RARITY2: { es: "Libreta fina", en: "Thin Booklet" },
  TREASURE_KNOWLEDGE_RARITY3: { es: "Tomo anciano", en: "Ancient Tome" },
  TREASURE_SILVERWARE_RARITY1: { es: "Copa de plata", en: "Silver Cup" },
  TREASURE_SILVERWARE_RARITY2: { es: "Espejo de plata", en: "Silver Mirror" },
  TREASURE_SILVERWARE_RARITY3: { es: "Lámpara de plata", en: "Silver Candelabrum" },
  TREASURE_DECORATIVE_RARITY1: { es: "Simple juguete de piedra", en: "Simple Stone Toy" },
  TREASURE_DECORATIVE_RARITY2: { es: "Máscara de piedra", en: "Stone Mask" },
  TREASURE_DECORATIVE_RARITY3: { es: "Imagen de piedra", en: "Stone Idol" },
  TREASURE_CEREMONIAL_RARITY1: { es: "Globo crucífero", en: "Ornamental Scepter" },
  TREASURE_CEREMONIAL_RARITY2: { es: "Cetro ornamental", en: "Globus Cruciger" },
  TREASURE_CEREMONIAL_RARITY3: { es: "Corona dorada", en: "Golden Crown" },
  TREASURE_TRIBAL_RARITY1: { es: "Talismán de pluma", en: "Feather Talisman" },
  TREASURE_TRIBAL_RARITY2: { es: "Atrapa sueños", en: "Dreamcatcher" },
  TREASURE_TRIBAL_RARITY3: { es: "Hechizo sagrado", en: "Holy Fetish" },
  TREASURE_RITUAL_RARITY1: { es: "Velas de ritual", en: "Ritual Candles" },
  TREASURE_RITUAL_RARITY2: { es: "Cáliz de sangre", en: "Blood Chalice" },
  TREASURE_RITUAL_RARITY3: { es: "Daga de sacrificio", en: "Sacrificial Dagger" },
  TREASURE_AVALON_RARITY1: { es: "Marco dorado", en: "Golden Frame" },
  TREASURE_AVALON_RARITY2: { es: "Giroscopio dorado", en: "Golden Gyroscope" },
  TREASURE_AVALON_RARITY3: { es: "Sextante dorado", en: "Golden Sextant" },
  T1_SILVERBAG_NONTRADABLE: { es: "Bolsa de plata del principiante", en: "Beginner's Bag of Silver" },
  T2_SILVERBAG_NONTRADABLE: { es: "Bolsa de plata del novato", en: "Novice's Bag of Silver" },
  T3_SILVERBAG_NONTRADABLE: { es: "Bolsa de plata del obrero", en: "Journeyman's Bag of Silver" },
  T4_SILVERBAG_NONTRADABLE: { es: "Bolsa de plata del iniciado", en: "Adept's Bag of Silver" },
  T5_SILVERBAG_NONTRADABLE: { es: "Bolsa de plata del experto", en: "Expert's Bag of Silver" },
  T6_SILVERBAG_NONTRADABLE: { es: "Bolsa de plata del maestro", en: "Master's Bag of Silver" },
  T7_SILVERBAG_NONTRADABLE: { es: "Bolsa de plata del gran maestro", en: "Grandmaster's Bag of Silver" },
  T8_SILVERBAG_NONTRADABLE: { es: "Bolsa de plata del anciano", en: "Elder's Bag of Silver" },
};

// Imported only by the development preview, so Vite can remove its copy too.
export const UPDATE_PREVIEW_TEXT = {
  es: {
    button: "Vista previa del modal",
    highlights: ["Reparto rápido con los participantes de la sesión.", "Comprobantes panorámicos para grupos grandes."],
  },
  en: {
    button: "Preview update modal",
    highlights: ["Auto-Split with the session roster.", "Wide receipts for large groups."],
  },
};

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
    taxShort: "Impuesto",
    scoutPoolLabel: "Para Scouts",
    scoutRole: "Scout",
    presetMember: "Miembro",
    presetExcluded: "Excluido",
    presetAdd: "Añadir",
    presetPasteHint: "Pega nombres separados por comas o saltos de línea.",
    presetAddCount: "Introduce cuántas plazas quieres añadir.",
    officerRosterHint: "La lista empieza con quienes recogieron botín. Añade al resto por nombre o por cantidad.",
    rosterByCount: "Añadir por cantidad",
    rosterByName: "Añadir por nombre",
    splitDestination: "Destino del reparto",
    auditPendingPlayers: "Jugadores con pendientes",
    officerUnknownValue: "Sin precio",
    officerAuditPng: "Descargar auditoría PNG",
    officerAuditSaved: "Auditoría guardada",
    officerAuditError: "No se pudo guardar la auditoría.",
    auditSyncNote: "Se sincronizan los pendientes y las bolsas del periodo.",
    auditNoTrade: "Sin ítems comerciables en este periodo.",
    auditPending: "Pendiente",
    auditLosses: "Con pérdidas",
    auditComplete: "Entregado",
    auditPendingItems: "Ítems pendientes",
    auditPendingValue: "Valor pendiente",
    auditChestTitle: "Revisión del cofre",
    auditDeposited: "Depositado",
    auditWithdrawnLabel: "Retirado",
    auditReturnedLabel: "Devuelto",
    auditNoNetChange: "Sin movimiento neto",
    auditPlayers: "Jugadores",
    auditTradeCount: "Ítems comerciables",
    officerHistory: "Historial",
    quickSplit: "Reparto rápido",
    quickSplitHint: "Reparte el bote a partes iguales entre todos, sin ajustes ni multas.",
    quickDone: "Reparto igual aplicado",
    advancedSplit: "Opciones avanzadas",
    splitPot: "Bote / Cofre",
    splitPeople: "Participantes y roles",
    splitProof: "Comprobante",
    localSample: "Ejemplo local · No se guarda en el historial",
    roamingSample: "Ejemplo Roaming (12 jug.)",
    ctaSample: "Ejemplo CTA (80 jug.)",
    ctaLoad: "Cargar ejemplo CTA (80 jug.)",
    leaveSample: "Salir del ejemplo",
    pendingSilver: "Plata pendiente",
    auditLootCount: "Objetos saqueados",
    auditDepositCount: "Depositados",
    auditBagCount: "Bolsas no comerciables",
    splitFromSession: "De la sesión",
    splitManual: "Manual",
    mapCounter: "Mapas",
    mapCountHint: "Mazmorras completadas",
    pearlTint: "Perla",
    fairIp: "IP justa",
    ipDifference: "IP del asesino menos IP de la víctima",
    victimInventory: "Inventario de la víctima",
    linuxCommandHelp: "Autoriza la lectura pasiva de red en Linux sin abrir la app como administrador.",
    privacyTitle: "Privacidad y cumplimiento de Albion Online",
    privacySummary: "La detección es pasiva y tu historial se guarda en este equipo.",
    privacyTrafficTitle: "Lectura pasiva de UDP",
    privacyTraffic: "Al activar la detección, Endurance solo escucha los paquetes UDP de Albion que recibe tu equipo. No modifica ni inyecta paquetes.",
    privacyClientTitle: "El cliente de juego",
    privacyClient: "Endurance no lee la memoria del cliente ni inyecta DLL o código en el juego. Tampoco superpone información sobre la partida.",
    privacyPlayTitle: "Juego limpio",
    privacyPlay: "No hay radar ni detección de jugadores fuera de pantalla. Endurance no ejecuta macros, simula pulsaciones ni automatiza acciones.",
    privacyLocalTitle: "Historial local",
    privacyLocal: "El historial se guarda en una base de datos SQLite local. No necesitas una cuenta de Endurance y no se envía telemetría.",
    privacyNetworkTitle: "Conexiones",
    privacyNetwork: "Endurance consulta fuentes públicas para perfiles, precios, noticias y actualizaciones. Si activas Móvil QR, compartes la sesión en tu red local mediante el enlace del QR.",
    privacySourceTitle: "Código abierto · GPL-3.0",
    privacySource: "Puedes revisar en GitHub cómo se leen los eventos, se calculan los repartos y se guardan los datos.",
    npcapMode: "Durante la instalación, marca «Install Npcap in WinPcap API-compatible Mode». Esta opción sustituye WinPcap si ya está instalado. Si restringes el acceso a administradores, necesitarás autorización para iniciar la detección.",
    smartScreenTitle: "Primer inicio de Endurance",
    smartScreenGuide: "Si SmartScreen muestra un aviso, verifica el instalador oficial de Endurance. Si confías en él, elige Más información → Ejecutar de todas formas.",
    smartControl: "En instalaciones limpias de Windows 11, el Control inteligente de aplicaciones puede bloquear el .exe sin firma sin ofrecer excepciones.",
    smartControlPath: "Para desactivarlo en todo el equipo, ve a Seguridad de Windows → Control de aplicaciones y navegador → Configuración de Control inteligente de aplicaciones → Desactivado. Defender sigue activo.",
    macBadge: "Beta experimental · Buscamos testers",
    macLead: "Endurance para Apple Silicon e Intel. Esta beta aún no está firmada.",
    macInstallTitle: "Instala Endurance",
    macInstall: "Descarga el .dmg de GitHub Releases (aarch64 para Apple Silicon o x64 para Intel). Ábrelo y arrastra Endurance a /Applications.",
    macFirstTitle: "Primer inicio con Gatekeeper",
    macFirst: "Si Gatekeeper bloquea la beta, verifica primero el SHA-256. Solo si confías en el archivo, quita la cuarentena en Terminal y abre Endurance.",
    macTestTitle: "Cuéntanos cómo te fue",
    macTest: "Los paquetes se compilan en CI y aún no se han probado en un Mac físico. Cuéntanos en GitHub o Discord si funcionan la captura y Móvil QR. Indica tu chip y versión de macOS.",
    quickGuide: "En Individual, abre Recolección o Pesca y revisa los objetos no comerciables, la plata gastada, los impuestos y el saldo neto. En ZvZ / CTA, el 100 % va al gremio por defecto. Puedes elegir reparto individual y filtrar la auditoría con «Solo pendientes».",
    activityPicker: "Actividad",
    activityCustom: "Personalizada",
    trackingWorkflow: "Reparto igual. Las bolsas de plata quedan separadas del cofre.",
    gankingWorkflow: "Separa reparaciones y monturas del botín PvP y añade a los Scouts.",
    avaWorkflow: "Asigna Caller y Scouts. Los tomos y las bolsas no cuentan como faltantes.",
    bossWorkflow: "Incluye a quienes vigilan las entradas fuera del grupo de fama. Cobran como Scouts aunque no ganen fama.",
    castleWorkflow: "Cuenta los cofres y elige cuánto reservar para el gremio.",
    ctaWorkflow: "Audita los depósitos antes de reservar el botín para regear o repartirlo.",
    dungeonWorkflow: "Ajusta los gastos y el reparto de la sesión.",
    presetReserve: "Reserva de regear",
    presetReserveHelp: "Aparta un % del bote para el fondo de regear del gremio antes de repartir.",
    guildDeposit: "Depósito en el banco del gremio",
    openedChests: "Cofres abiertos",
    auditAll: "Todos", pendingOnly: "Solo pendientes",
    presetBank: "100 % al gremio",
    presetEqual: "Repartir entre jugadores",
    presetScouts: "Scouts",
    presetCaller: "Caller",
    presetRepairs: "Reparaciones",
    presetMounts: "Reparaciones y monturas",
    presetTax: "Impuesto del gremio",
    presetAssignRole: "Añadir como",
    presetAssignScout: "Añade un Scout o asígnale el rol en la lista.",
    presetAssignCaller: "Asigna el rol de Caller en la lista.",
    presetBoundDeduct: "Descontar bolsas no comerciables",
    presetBoundNote: "El descuento se limita al pago de cada jugador y pasa al banco del gremio. Los tomos quedan fuera.",
    boundPerPlayer: "Plata en bolsas",
    boundRetained: "Retención por bolsas",
    boundOffset: "Bolsas descontadas",
    unnamedSlots: "Plazas sin nombre",
    addUnnamed: "Crear plazas sin nombre",
    unnamedMember: "Miembro",
    presetRoster: "Participantes",
    presetAddNames: "Añadir jugadores",
    presetList: "Nombre o pega una lista",
    presetTaxAmount: "Plata",
    oneCastleChest: "cofre de castillo",
    manyCastleChests: "cofres de castillo",
    oneObjective: "cofre abierto",
    manyObjectives: "cofres abiertos",
    sessionChestDrops: "Cofres abiertos",
    sessionLoot: "Botín",
    lootRecent: "Reciente",
    lootHighestValue: "Mayor valor",
    partyLootTotal: "Plata estimada total",
    general: "General", gathering: "Recolección", fishing: "Pesca",
    earned: "Plata ganada", spent: "Plata gastada", netBalance: "Balance neto",
    repairs: "Reparaciones", purchases: "Compras", trades: "Trades", taxes: "Impuestos", other: "Otros",
    unitsLooted: "Unidades",
    partyDirectSilver: "Plata recogida",
    officerAlly: "Aliado",
    partyTanks: "Tanques",
    partyHealers: "Healers",
    partySupports: "Soportes",
    partyLootDetails: "Botín de {player}",
    partyNoDrops: "Sin objetos recogidos",
    officerDrop: "Mejor drop",
    officerItem: "ítem",
    officerItems: "ítems",
    officerTradeSilver: "Comerciable",
    chestLogStale: "El registro pegado termina antes de tu última recogida. Albion puede tardar unos segundos en actualizar el cofre; espera un momento y vuelve a copiar.",
    missingLoot: "Falta loot",
    downloadReceipt: "Descargar comprobante PNG",
    depositedSilver: "Plata depositada",
    receiptPreparing: "Preparando comprobante…",
    chestGuide: "Pega el registro del cofre a la izquierda y revisa las entregas por jugador a la derecha.",
    chestCaptured: "Capturado",
    chestPendingTab: "Pendientes",
    chestDeliveredTab: "Entregados",
    chestLostCombat: "Perdido en combate",
    chestUndo: "Deshacer",
    chestLostRestored: "Restaurado a pendientes.",
    chestWithdrew: "Sacó del cofre (-{count})",
    guildSplitNote: "Todo el saldo disponible va al gremio. Los jugadores no reciben pagos.",
    pendingChest: "Pendiente de cofre:",
    auditGenerating: "Generando PNG…",
    auditSaved: "Guardado",
    auditDownloads: "PNG guardado en Descargas",
    auditDesktop: "PNG guardado en el Escritorio",
    auditHome: "PNG guardado en tu carpeta personal",
    copyTransfer: "Copiar importe para transferir",
    zoomReceipt: "Ampliar comprobante",
    closeReceipt: "Cerrar comprobante ampliado",
    receiptTitle: "Comprobante de reparto",
    auditWithdrew: "Retiró",
    auditItemUnits: "Ítems",
    auditMissingDetail: "Objetos pendientes por jugador",
    officerScope: "Ámbito de captura",
    scopeGuild: "Solo mi gremio",
    scopeAlliance: "Gremio + Alianza",
    officerMyGuild: "Mi gremio",
    officerAllies: "Aliados",
    officerAlliesSilver: "Total aliados",
    officerNoAllies: "Aún no hay recogidas de jugadores aliados.",
    officerTrash: "Ocultar basura",
    officerRats: "Externos / Ratas",
    officerRatsNote: "Estos jugadores quedan fuera del recuento del cofre y del reparto.",
    officerUnavailable: "No se pudo actualizar la captura. Reintentando…",
    officerWaiting: "Esperando datos del gremio",
    officerNoLoot: "Aún no hay recogidas en este ámbito.",
    officerNoGuild: "Detecta tu gremio en Albion o selecciónalo en Ajustes. Las recogidas sin verificar quedan en Externos.",
    officerReview: "Auditar contra cofre",
    officerObjectives: "Cofres de castillo / Outposts",
    officerOneLess: "Restar un cofre",
    officerOneMore: "Sumar un cofre",
    officerTradable: "Ítems comerciables",
    officerPersonal: "Bolsas no comerciables",
    officerCombat: "En combate",
    officerCombatHint: "Automático: equipo recogido dentro de los 15 s tras daño, curación o bajas activas.",
    officerSourcePlayer: "PvP",
    officerSourceChest: "Cofre",
    officerSourceObjective: "Objetivo",
    officerLooters: "Jugadores con botín",
    nontradable: "No comerciable",
    boundBags: "Bolsas de plata",
    boundTomes: "Tomos",
    boundNote: "Los objetos personales no se pueden depositar y quedan fuera de los pendientes.",
    sessionResetNote: "Se reiniciarán los contadores individuales, de grupo y de ZvZ. La detección seguirá como está.",
    captureMismatchBanner: "Detectado otro personaje/servidor: {name} ({server}). Captura en pausa para no mezclar con {activeProfile}.",
    captureMismatchUnknownPlayer: "Otro personaje",
    captureMismatchSwitch: "Cambiar a {target}",
    captureMismatchSeparate: "Iniciar sesión separada",
    captureMismatchSwitched: "Perfil cambiado a {target}.",
    captureMismatchSeparated: "Sesión separada iniciada para {target}.",
    captureAutoStartHint: "Cuando está activada, Endurance inicia la captura automáticamente al abrir la app.",
    combatNav: "Combate y botín",
    combatTabZvz: "ZvZ",
    sessionFame: "Fama",
    sessionTime: "Tiempo",
    sessionEstSilver: "Plata",
    sessionDamage: "Daño",
    sessionHealing: "Curación",
    sessionDps: "DPS",
    sessionRateFame: "Fama/h",
    sessionRateSilver: "Plata est./h",
    sessionMobBags: "Bolsas",
    zoneWaiting: "Esperando cambio de mapa",
    itemUnknown: "Objeto sin identificar",
    itemBoundTome: "Tomo de conocimiento",
    lootShowMore: "Mostrar más ({count} restantes)",
    lootSearch: "Buscar objeto o jugador",
    lootNoMatches: "Sin coincidencias",
    importActiveParty: "Importar grupo activo",
    assignScoutPct: "Marca al menos 1 Scout para aplicar su %",
    assignCallerPct: "Marca al menos 1 Caller para aplicar su %",
    retryReceipt: "Reintentar vista",
    appendChestPage: "+ Añadir otra página del cofre",
    pasteNextChestPage: "Pega aquí la siguiente página (Ctrl+V)",
    cancelChestPage: "Cancelar",
    chestLogPaste: "Pega una página del cofre con las fechas completas",
    chestPageHint: "Albion solo copia 1 página del cofre (~100 filas). Si faltan depósitos, pasa a la siguiente página en el juego y usa «+ Añadir página».",
    chestUnpriced: "sin precio",
    partyTaken: "Daño recibido",
    partyTakenTotal: "Daño recibido total",
    partyPerSecond: "por segundo",
    partyLeft: "Salió del grupo",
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
    craftOutlier: "Precio atípico",
    craftReference: "Se usa el precio de referencia del mercado.",
    craftQualityAuto: "Automático",
    craftQualityAutoHint: "Usa el mejor precio real activo entre Normal y Sobresaliente.",
    craftQualityCities: "{count} ciudades con precio activo",
    craftQualityOneCity: "1 ciudad con precio activo",
    craftQualityNoPrices: "Sin precios activos",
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
    updateUnavailable: "Actualizaciones en pausa. Puede que aún no haya una versión pública o que estés sin conexión. Puedes seguir usando Endurance.",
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
    combatTabSolo: "Solo",
    combatTabParty: "Party",
    taxShort: "Guild tax",
    scoutPoolLabel: "Scout bonus",
    scoutRole: "Scout",
    presetMember: "Member",
    presetExcluded: "Excluded",
    presetAdd: "Add",
    presetPasteHint: "Paste names separated by commas or line breaks.",
    presetAddCount: "Enter how many unnamed players to add.",
    officerRosterHint: "The list starts with looters. Add the others by name or by count.",
    rosterByCount: "Add by count",
    rosterByName: "Add by name",
    splitDestination: "Split destination",
    auditPendingPlayers: "Players with pending items",
    officerUnknownValue: "Unpriced",
    officerAuditPng: "Download audit PNG",
    officerAuditSaved: "Audit saved",
    officerAuditError: "Could not save the audit.",
    auditSyncNote: "Pending returns and bags from this period sync.",
    auditNoTrade: "No tradable items in this period.",
    auditPending: "Pending",
    auditLosses: "With losses",
    auditComplete: "Delivered",
    auditPendingItems: "Pending items",
    auditPendingValue: "Pending value",
    auditChestTitle: "Chest review",
    auditDeposited: "Deposited",
    auditWithdrawnLabel: "Withdrawn",
    auditReturnedLabel: "Returned",
    auditNoNetChange: "No net change",
    auditPlayers: "Players",
    auditTradeCount: "Tradable items",
    officerHistory: "History",
    quickSplit: "Auto-Split",
    quickSplitHint: "Split the pot equally among everyone, without adjustments or fines.",
    quickDone: "Equal split applied",
    advancedSplit: "Advanced options",
    splitPot: "Pot / Chest",
    splitPeople: "Participants and roles",
    splitProof: "Receipt",
    localSample: "Local sample · Never saved to history",
    roamingSample: "Roaming sample (12 players)",
    ctaSample: "CTA sample (80 players)",
    ctaLoad: "Load CTA sample (80 players)",
    leaveSample: "Exit sample",
    pendingSilver: "Pending silver",
    auditLootCount: "Items looted",
    auditDepositCount: "Deposited",
    auditBagCount: "Non-tradable bags",
    splitFromSession: "From session",
    splitManual: "Manual",
    mapCounter: "Maps",
    mapCountHint: "Dungeons completed",
    pearlTint: "Pearl",
    fairIp: "Fair IP",
    ipDifference: "Killer IP minus victim IP",
    victimInventory: "Victim inventory",
    linuxCommandHelp: "Grants passive network-capture permission on Linux without running the app as root.",
    privacyTitle: "Privacy & Albion Online compliance",
    privacySummary: "Detection is passive and your history stays on this device.",
    privacyTrafficTitle: "Passive UDP capture",
    privacyTraffic: "When detection is enabled, Endurance only listens to Albion UDP packets received by your computer. It never modifies or injects packets.",
    privacyClientTitle: "Game client",
    privacyClient: "Endurance never reads client memory, injects DLLs or code into the game, or draws overlays on the game.",
    privacyPlayTitle: "Fair play",
    privacyPlay: "There is no radar or off-screen player detection. Endurance does not run macros, simulate input or automate gameplay.",
    privacyLocalTitle: "Local history",
    privacyLocal: "History is stored in a local SQLite database. No Endurance account is required and no telemetry is sent.",
    privacyNetworkTitle: "Connections",
    privacyNetwork: "Endurance uses public sources for profiles, prices, news and updates. If you enable Mobile QR, you share session data on your local network through the QR link.",
    privacySourceTitle: "Open source · GPL-3.0",
    privacySource: "You can review how Endurance reads events, calculates payouts and stores data on GitHub.",
    npcapMode: "During setup, check “Install Npcap in WinPcap API-compatible Mode”. This option replaces WinPcap if installed. Restricting access to administrators requires approval to start detection.",
    smartScreenTitle: "Starting Endurance for the first time",
    smartScreenGuide: "If SmartScreen warns you, verify the official Endurance installer. If you trust it, choose More info → Run anyway.",
    smartControl: "On a clean Windows 11 install, Smart App Control may block the unsigned .exe with no option to run it.",
    smartControlPath: "To turn it off system-wide, go to Windows Security → App & browser control → Smart App Control settings → Off. Defender stays active.",
    macBadge: "Experimental beta · Looking for testers",
    macLead: "Endurance for Apple Silicon and Intel. This beta is unsigned.",
    macInstallTitle: "Install Endurance",
    macInstall: "Download the .dmg from GitHub Releases (aarch64 for Apple Silicon or x64 for Intel). Open it and drag Endurance to /Applications.",
    macFirstTitle: "First launch with Gatekeeper",
    macFirst: "If Gatekeeper blocks the beta, verify its SHA-256 first. Only if you trust the file, remove quarantine in Terminal and open Endurance.",
    macTestTitle: "Share your results",
    macTest: "CI builds these packages. We haven’t tested them on a physical Mac yet. Tell us on GitHub or Discord whether capture and Mobile QR work. Include your chip and macOS version.",
    quickGuide: "In Solo, open Gathering or Fishing and check untradable items, Silver Spent, Taxes and Net balance. ZvZ / CTA defaults to a 100% guild deposit. Switch to individual split if needed and use Pending only to audit outstanding deposits.",
    activityPicker: "Activity",
    activityCustom: "Custom",
    trackingWorkflow: "Equal split. Silver bags stay separate from the chest.",
    gankingWorkflow: "Deduct repairs and mounts from PvP loot and add the Scouts.",
    avaWorkflow: "Assign Caller and Scouts. Tomes and silver bags never count as missing.",
    bossWorkflow: "Include Scouts watching entrances outside the fame party. They earn Scout pay even without fame.",
    castleWorkflow: "Count the chests and choose how much to keep for the guild.",
    ctaWorkflow: "Audit deposits before reserving loot for regear or splitting it.",
    dungeonWorkflow: "Adjust expenses and split the session loot.",
    presetReserve: "Regear reserve",
    presetReserveHelp: "Sets aside a % of the pot for the guild regear fund before splitting.",
    guildDeposit: "Guild bank deposit",
    openedChests: "Chests opened",
    auditAll: "All", pendingOnly: "Pending only",
    presetBank: "100% to guild",
    presetEqual: "Split among players",
    presetScouts: "Scouts",
    presetCaller: "Caller",
    presetRepairs: "Repairs",
    presetMounts: "Repairs and mounts",
    presetTax: "Guild tax",
    presetAssignRole: "Add as",
    presetAssignScout: "Add a Scout or assign the role in the list.",
    presetAssignCaller: "Assign the Caller role in the list.",
    presetBoundDeduct: "Deduct non-tradable bags",
    presetBoundNote: "Deductions are capped at each payout and go to the guild bank. Tomes are excluded.",
    boundPerPlayer: "Silver in bags",
    boundRetained: "Bag offsets retained",
    boundOffset: "Bags deducted",
    unnamedSlots: "Unnamed slots",
    addUnnamed: "Add unnamed players",
    unnamedMember: "Member",
    presetRoster: "Participants",
    presetAddNames: "Add players",
    presetList: "Name or paste a list",
    presetTaxAmount: "Silver",
    oneCastleChest: "castle chest",
    manyCastleChests: "castle chests",
    oneObjective: "chest opened",
    manyObjectives: "chests opened",
    sessionChestDrops: "Chests opened",
    sessionLoot: "Loot",
    lootRecent: "Recent",
    lootHighestValue: "Highest value",
    partyLootTotal: "Total estimated silver",
    general: "General", gathering: "Gathering", fishing: "Fishing",
    earned: "Silver earned", spent: "Silver spent", netBalance: "Net balance",
    repairs: "Repairs", purchases: "Purchases", trades: "Trades", taxes: "Taxes", other: "Other",
    unitsLooted: "Units",
    partyDirectSilver: "Silver picked up",
    officerAlly: "Ally",
    partyTanks: "Tanks",
    partyHealers: "Healers",
    partySupports: "Supports",
    partyLootDetails: "Loot from {player}",
    partyNoDrops: "No items picked up",
    officerDrop: "Top drop",
    officerItem: "item",
    officerItems: "items",
    officerTradeSilver: "Tradable",
    chestLogStale: "The pasted log ends before your latest pickup. Albion can take a few seconds to refresh chest logs; wait a moment and copy again.",
    missingLoot: "Missing loot",
    downloadReceipt: "Download PNG receipt",
    depositedSilver: "Deposited silver",
    receiptPreparing: "Preparing receipt…",
    chestGuide: "Paste the chest log on the left and review each player’s deposits on the right.",
    chestCaptured: "Captured",
    chestPendingTab: "Pending",
    chestDeliveredTab: "Delivered",
    chestLostCombat: "Lost in combat",
    chestUndo: "Undo",
    chestLostRestored: "Restored to pending.",
    chestWithdrew: "Withdrew from chest (-{count})",
    guildSplitNote: "The guild receives the full available balance. Players receive no payouts.",
    pendingChest: "Pending chest:",
    auditGenerating: "Generating PNG…",
    auditSaved: "Saved",
    auditDownloads: "PNG saved to Downloads",
    auditDesktop: "PNG saved to Desktop",
    auditHome: "PNG saved to your home folder",
    copyTransfer: "Copy amount to transfer",
    zoomReceipt: "Enlarge receipt",
    closeReceipt: "Close enlarged receipt",
    receiptTitle: "Loot split receipt",
    auditWithdrew: "Withdrew",
    auditItemUnits: "Items",
    auditMissingDetail: "Pending items by player",
    officerScope: "Capture scope",
    scopeGuild: "My guild only",
    scopeAlliance: "Guild + Alliance",
    officerMyGuild: "My guild",
    officerAllies: "Allies",
    officerAlliesSilver: "Allies total",
    officerNoAllies: "No allied player pickups yet.",
    officerTrash: "Hide trash",
    officerRats: "External / Rats",
    officerRatsNote: "These players are excluded from the chest count and payouts.",
    officerUnavailable: "Could not refresh capture. Retrying…",
    officerWaiting: "Waiting for guild details",
    officerNoLoot: "No pickups in this scope yet.",
    officerNoGuild: "Join Albion or choose your guild in Settings. Unverified pickups stay under External.",
    officerReview: "Audit against chest",
    officerObjectives: "Castle / Outpost chests",
    officerOneLess: "Subtract a chest",
    officerOneMore: "Add a chest",
    officerTradable: "Tradable items",
    officerPersonal: "Non-tradable bags",
    officerCombat: "In combat",
    officerCombatHint: "Automatic: player gear taken within 15 seconds of active damage, healing, or deaths.",
    officerSourcePlayer: "PvP",
    officerSourceChest: "Chest",
    officerSourceObjective: "Objective",
    officerLooters: "Looters",
    nontradable: "Untradable",
    boundBags: "Silver bags",
    boundTomes: "Tomes",
    boundNote: "Personal items cannot be deposited and are excluded from pending returns.",
    sessionResetNote: "Solo, party and ZvZ counters will reset. Detection settings will stay the same.",
    captureMismatchBanner: "Different character/server detected: {name} ({server}). Capture paused to avoid mixing with {activeProfile}.",
    captureMismatchUnknownPlayer: "Another character",
    captureMismatchSwitch: "Switch to {target}",
    captureMismatchSeparate: "Start separate session",
    captureMismatchSwitched: "Switched profile to {target}.",
    captureMismatchSeparated: "Started separate session for {target}.",
    captureAutoStartHint: "When enabled, Endurance starts passive capture automatically on launch.",
    combatNav: "Combat and loot",
    combatTabZvz: "ZvZ",
    sessionFame: "Fame",
    sessionTime: "Time",
    sessionEstSilver: "Silver",
    sessionDamage: "Damage",
    sessionHealing: "Healing",
    sessionDps: "DPS",
    sessionRateFame: "Fame/h",
    sessionRateSilver: "Est. silver/h",
    sessionMobBags: "Bags",
    zoneWaiting: "Waiting for zone change",
    itemUnknown: "Unidentified item",
    itemBoundTome: "Tome of Insight",
    lootShowMore: "Show more ({count} remaining)",
    lootSearch: "Search items or players",
    lootNoMatches: "No matches",
    importActiveParty: "Import active party",
    assignScoutPct: "Assign at least 1 Scout to apply their %",
    assignCallerPct: "Assign at least 1 Caller to apply their %",
    retryReceipt: "Retry preview",
    appendChestPage: "+ Append chest page",
    pasteNextChestPage: "Paste the next page here (Ctrl+V)",
    cancelChestPage: "Cancel",
    chestLogPaste: "Paste a chest page with complete timestamps",
    chestPageHint: "Albion only copies 1 chest page (~100 rows). If deposits are missing, go to the next page in the game and use “+ Append chest page”.",
    chestUnpriced: "unpriced",
    partyTaken: "Damage taken",
    partyTakenTotal: "Total damage taken",
    partyPerSecond: "per second",
    partyLeft: "Left party",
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
    craftOutlier: "Outlier price",
    craftReference: "Using the market reference price.",
    craftQualityAuto: "Auto",
    craftQualityAutoHint: "Uses the best active realistic price across Normal to Outstanding.",
    craftQualityCities: "{count} cities with active prices",
    craftQualityOneCity: "1 city with active prices",
    craftQualityNoPrices: "No active prices",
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
    updateUnavailable: "Updates are paused. A public release may not be available yet, or you may be offline. You can keep using Endurance.",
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
