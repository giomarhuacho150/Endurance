import type { ActivityProfile, AlbionServer, Language } from "../types/whiteledger";

export function formatSilver(amount: number, lang: Language): string {
  const safe = Math.trunc(Number.isFinite(amount) ? amount : 0);
  return new Intl.NumberFormat(lang === "es" ? "es-ES" : "en-US").format(safe);
}

export function activityLabel(activity: ActivityProfile, lang: Language): string {
  const labels: Record<ActivityProfile, { es: string; en: string }> = {
    world_boss: { es: "World Boss (WB)", en: "World Boss (WB)" },
    avalonian: { es: "Avaloniana (Ava)", en: "Avalonian (Ava)" },
    ganking: { es: "Gankeo", en: "Ganking" },
    tracking: { es: "Rastreo", en: "Tracking" },
    static_dungeon: { es: "Estática", en: "Static" },
    zvz: { es: "ZvZ / CTA", en: "ZvZ / CTA" },
  };
  return labels[activity][lang];
}

export function serverLabel(server: AlbionServer, lang: Language): string {
  const map: Record<AlbionServer, { es: string; en: string }> = {
    americas: { es: "América (NA)", en: "Americas (NA)" },
    europe: { es: "Europa (EU)", en: "Europe (EU)" },
    asia: { es: "Asia (East)", en: "Asia (East)" },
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
    battlemount: { es: "Battlemount", en: "Battlemount" },
    unknown: { es: "Sin clasificar", en: "Unknown" },
  };
  return map[role]?.[lang] ?? role;
}

export const TEXT = {
  es: {
    appTagline: "Offline-First • Anti-Ban SBI • GPL-3.0",
    navAuditor: "Auditor & Splits",
    navMarket: "Mercado Multi-Ciudad",
    navRegears: "Regears (CTA)",
    navSettings: "Ajustes & Gremio",
    activeProfile: "Perfil activo",
    offlineSqlBadge: "SQLite Local • Sin overlays",
    copied: "Copiado al portapapeles",

    // Auditor & Splits
    auditorTitle: "Auditor de Cofres & Calculadora de Splits",
    auditorSubtitle:
      "Flujo continuo: pega el Chest Log (Ctrl+V), fusiona logs multi-caller, audita Anti-Ratas y calcula el split en enteros i64.",
    loadWbDemo: "Cargar Demo WB",
    chestLogLabel: "Registro de Cofre (Ctrl+V directo — ES / EN)",
    chestLogPlaceholder:
      "Pega aquí el registro copiado del cofre de Albion (Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad)...",
    multiCallerTitle: "Logs Externos Multi-Caller (AO Loot Logger / CSV)",
    addCaller: "Añadir Caller",
    importCsvFile: "Importar CSV",
    runAuditBtn: "Ejecutar Auditoría Anti-Ratas",
    saveAuditBtn: "Guardar Sesión SQLite",
    pushToSplitBtn: "Enviar jugadores al Split →",
    statusAll: "Todos",
    statusMissing: "Faltante",
    statusDeposited: "Depositado",
    statusLostOnDeath: "Perdido al morir",
    statusResolved: "Resuelto",
    markResolved: "Resolver",
    markLostDeath: "Murió",
    suspiciousWithdrawalsTitle: "Retiros netos sospechosos detectados en el cofre",
    missingSilverEst: "Valor faltante est.",
    multiCallerMerged: "Fusión Multi-Caller",

    // Split Panel
    splitTitle: "Calculadora Determinista de Splits (i64)",
    sessionTitleLabel: "Nombre de la sesión",
    valuationTabDiscount: "Descuento de Tab (-%)",
    valuationManualClosed: "Precio Cerrado Manual",
    estimatedTabSilver: "Valor estimado del tab (silver)",
    tabDiscountPct: "Descuento tab (%)",
    closedSilver: "Precio cerrado real (silver)",
    guildTaxPct: "Impuesto gremio (%)",
    taxBaseLabel: "Base impuesto",
    taxAfterExpenses: "Tras gastos",
    taxEffectiveGross: "Bruto efectivo",
    fineDestLabel: "Destino de multas",
    fineDestGuild: "Fondo del gremio",
    fineDestParty: "Redistribuir al grupo",
    priorExpenses: "Gastos previos (reparación, mapas, comida)",
    addExpense: "Añadir gasto",
    participantsTitle: "Participantes, Roles, Scouts y Multas",
    addParticipant: "Añadir jugador",
    addScout: "+ Scout (Pago fijo)",
    calculateSplitBtn: "Calcular Split (i64)",
    saveSplitBtn: "Calcular y Guardar",
    copyDiscord: "Copiar Discord",
    exportCsv: "Exportar CSV",
    exportJson: "Exportar JSON",
    conservationOk: "Invariante i64 verificada: 0 silver de fuga",
    recentSplits: "Historial reciente en SQLite",

    // Market
    marketTitle: "Mercado Multi-Ciudad (AODP + Caché SQLite)",
    marketSubtitle:
      "Compara órdenes de venta, órdenes de compra y Black Market en América, Europa y Asia con respaldo local offline.",
    searchItemPlaceholder: "Buscar por nombre (ES/EN) o Item ID (ej. T8_2H_CLEAVER_HELL@2)...",
    qualityLabel: "Calidad",
    enchantLabel: "Encanto",
    forceRefresh: "Forzar consulta en vivo",
    fetchPricesBtn: "Consultar Precios",
    cheapestSell: "Compra más barata",
    bestBuyOrder: "Mejor orden compra",
    blackMarket: "Black Market",
    arbitrageEst: "Spread / Arbitraje",
    cacheMode: "Caché SQLite",
    liveMode: "AODP en vivo",

    // Regears
    regearsTitle: "Verificación de Regears (CTA)",
    regearsSubtitle:
      "Consulta muertes de la Killboard pública por ventana UTC, detecta gankeos por umbral de ayudas y gestiona el checklist local.",
    guildIdLabel: "Guild ID (Killboard)",
    guildNameLabel: "Nombre de gremio",
    utcStartLabel: "Inicio UTC",
    utcEndLabel: "Fin UTC",
    assistThresholdLabel: "Umbral ayudas CTA",
    fetchKillboardBtn: "Consultar Killboard",
    importKillboardJsonBtn: "Importar JSON offline",
    gankAlertTag: "ALERTA GANKEO",
    ctaVerifiedTag: "CTA",
    statusPending: "Pendiente",
    statusApproved: "Aprobado",
    statusRejected: "Rechazado",
    statusPaid: "Pagado",
    allRoles: "Todos los roles",
    allStatuses: "Todos los estados",

    // Settings
    settingsTitle: "Ajustes & Perfil de Gremio",
    settingsSubtitle:
      "Configura el servidor, reglas económicas, umbrales de regear y comparte perfiles de gremio en JSON.",
    guildIdentity: "Identidad del Gremio y Servidor",
    searchKillboardGuild: "Buscar en Killboard",
    syncRosterKillboard: "Sincronizar miembros",
    economyRulesTitle: "Reglas Económicas por Defecto",
    regearRulesTitle: "Reglas de Regears y Montos por Rol (silver)",
    rosterTitle: "Lista de Miembros del Gremio (Ctrl+V)",
    saveProfileBtn: "Guardar Perfil en SQLite",
    newProfileBtn: "Nuevo Perfil",
    exportProfileBtn: "Exportar JSON",
    importProfileBtn: "Importar JSON",
  },
  en: {
    appTagline: "Offline-First • SBI Anti-Ban • GPL-3.0",
    navAuditor: "Auditor & Splits",
    navMarket: "Multi-City Market",
    navRegears: "Regears (CTA)",
    navSettings: "Settings & Guild",
    activeProfile: "Active Profile",
    offlineSqlBadge: "Local SQLite • Zero Overlays",
    copied: "Copied to clipboard",

    // Auditor & Splits
    auditorTitle: "Chest Auditor & Loot Split Calculator",
    auditorSubtitle:
      "Single-flow workflow: paste Chest Log (Ctrl+V), merge multi-caller logs, audit Anti-Rats, and compute deterministic i64 splits.",
    loadWbDemo: "Load WB Demo",
    chestLogLabel: "Chest Log (Direct Ctrl+V — EN / ES)",
    chestLogPlaceholder:
      "Paste the log copied from Albion guild chest (Date\tPlayer\tItem\tEnchantment\tQuality\tAmount)...",
    multiCallerTitle: "Multi-Caller External Logs (AO Loot Logger / CSV)",
    addCaller: "Add Caller",
    importCsvFile: "Import CSV",
    runAuditBtn: "Run Anti-Rats Audit",
    saveAuditBtn: "Save Session to SQLite",
    pushToSplitBtn: "Send Players to Split →",
    statusAll: "All",
    statusMissing: "Missing",
    statusDeposited: "Deposited",
    statusLostOnDeath: "Lost on Death",
    statusResolved: "Resolved",
    markResolved: "Resolve",
    markLostDeath: "Died",
    suspiciousWithdrawalsTitle: "Suspicious net withdrawals detected in chest tab",
    missingSilverEst: "Est. Missing Value",
    multiCallerMerged: "Multi-Caller Merge",

    // Split Panel
    splitTitle: "Deterministic Split Calculator (i64)",
    sessionTitleLabel: "Session Title",
    valuationTabDiscount: "Tab Discount (-%)",
    valuationManualClosed: "Manual Closed Price",
    estimatedTabSilver: "Estimated tab value (silver)",
    tabDiscountPct: "Tab discount (%)",
    closedSilver: "Actual closed price (silver)",
    guildTaxPct: "Guild tax (%)",
    taxBaseLabel: "Tax base",
    taxAfterExpenses: "After expenses",
    taxEffectiveGross: "Effective gross",
    fineDestLabel: "Fine destination",
    fineDestGuild: "Guild Fund",
    fineDestParty: "Redistribute to Party",
    priorExpenses: "Prior expenses (repairs, maps, consumables)",
    addExpense: "Add Expense",
    participantsTitle: "Participants, Roles, Scouts & Fines",
    addParticipant: "Add Player",
    addScout: "+ Scout (Fixed Pay)",
    calculateSplitBtn: "Calculate Split (i64)",
    saveSplitBtn: "Calculate & Save",
    copyDiscord: "Copy Discord",
    exportCsv: "Export CSV",
    exportJson: "Export JSON",
    conservationOk: "i64 invariant verified: 0 silver leakage",
    recentSplits: "Recent SQLite History",

    // Market
    marketTitle: "Multi-City Market (AODP + SQLite Cache)",
    marketSubtitle:
      "Compare sell orders, buy orders, and Black Market across Americas, Europe, and Asia with offline SQLite caching.",
    searchItemPlaceholder: "Search by name (EN/ES) or raw Item ID (e.g. T8_2H_CLEAVER_HELL@2)...",
    qualityLabel: "Quality",
    enchantLabel: "Enchant",
    forceRefresh: "Force live refresh",
    fetchPricesBtn: "Fetch Prices",
    cheapestSell: "Cheapest Sell",
    bestBuyOrder: "Highest Buy Order",
    blackMarket: "Black Market",
    arbitrageEst: "Spread / Arbitrage",
    cacheMode: "SQLite Cache",
    liveMode: "Live AODP",

    // Regears
    regearsTitle: "CTA Regear Verification",
    regearsSubtitle:
      "Query public Killboard deaths by UTC window, flag ganks using assist threshold, and manage your local SQLite checklist.",
    guildIdLabel: "Guild ID (Killboard)",
    guildNameLabel: "Guild Name",
    utcStartLabel: "UTC Start",
    utcEndLabel: "UTC End",
    assistThresholdLabel: "CTA Assist Threshold",
    fetchKillboardBtn: "Fetch Killboard",
    importKillboardJsonBtn: "Import Offline JSON",
    gankAlertTag: "GANK ALERT",
    ctaVerifiedTag: "CTA",
    statusPending: "Pending",
    statusApproved: "Approved",
    statusRejected: "Rejected",
    statusPaid: "Paid",
    allRoles: "All Roles",
    allStatuses: "All Statuses",

    // Settings
    settingsTitle: "Settings & Guild Profile",
    settingsSubtitle:
      "Configure region server, economy rules, regear thresholds, and import/export guild profiles as JSON.",
    guildIdentity: "Guild Identity & Server",
    searchKillboardGuild: "Search Killboard",
    syncRosterKillboard: "Sync Members",
    economyRulesTitle: "Default Economy Rules",
    regearRulesTitle: "Regear Rules & Role Allowances (silver)",
    rosterTitle: "Guild Member Roster (Ctrl+V)",
    saveProfileBtn: "Save Profile to SQLite",
    newProfileBtn: "New Profile",
    exportProfileBtn: "Export JSON",
    importProfileBtn: "Import JSON",
  },
} as const;
