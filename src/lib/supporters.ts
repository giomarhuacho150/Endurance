import type { Language } from "../types/endurance";

/**
 * ============================================================================
 *  CONFIGURACIÓN DE APOYO COMUNITARIO Y COLABORADORES DE ENDURANCE
 * ============================================================================
 *
 *  Endurance es una herramienta gratuita y de código abierto. Cualquier apoyo
 *  en Silver dentro de Albion Online es 100% voluntario y no desbloquea
 *  funciones ni ventajas.
 *
 *  Para actualizar la sección "Apoyar a Endurance" en Configuración:
 *
 *  1. `COMMUNITY_DISCORD_URL` apunta al Discord oficial de la comunidad.
 *     Debe empezar por `https://`.
 *
 *  2. `DONATION_UNIT` define la unidad mostrada junto a los aportes ("Silver").
 *
 *  3. `TOTAL_SILVER_OVERRIDE`:
 *     - Déjalo en `null` para calcular automáticamente la suma de `SUPPORTERS`.
 *     - O escribe un número entero en Silver (por ejemplo `12500000`) si
 *       quieres mostrar un total fijo.
 *
 *  4. Añade colaboradores reales al arreglo `SUPPORTERS` con este formato:
 *     {
 *       name: "NombreDelJugador",
 *       silverAmount: 12500000,
 *       note: "Gracias por mantener Endurance gratis.", // opcional
 *       badge: "Comunidad",                          // opcional
 *     }
 * ============================================================================
 */

export const DONATION_UNIT = "Silver" as const;

export const COMMUNITY_DISCORD_URL = "https://discord.gg/6tNR5xNu7Y";

export const TOTAL_SILVER_OVERRIDE: number | null = null;

export interface Supporter {
  name: string;
  silverAmount: number;
  note?: string;
  badge?: string;
}

export const SUPPORTERS: Supporter[] = [
  // Añade aquí los nombres y aportes reales en Silver. Ejemplo:
  // {
  //   name: "Kaelen",
  //   silverAmount: 12500000,
  //   note: "Gracias por mantener Endurance gratis.",
  //   badge: "Comunidad",
  // },
  // {
  //   name: "Luna",
  //   silverAmount: 2500000,
  // },
];

export function getSortedSupporters(): Supporter[] {
  return [...SUPPORTERS]
    .filter(
      (entry) =>
        entry.name.trim().length > 0 &&
        Number.isFinite(entry.silverAmount) &&
        entry.silverAmount >= 0,
    )
    .sort((a, b) => b.silverAmount - a.silverAmount);
}

export function getTotalSilver(): number {
  if (
    TOTAL_SILVER_OVERRIDE !== null &&
    Number.isFinite(TOTAL_SILVER_OVERRIDE) &&
    TOTAL_SILVER_OVERRIDE >= 0
  ) {
    return TOTAL_SILVER_OVERRIDE;
  }
  return getSortedSupporters().reduce((sum, entry) => sum + entry.silverAmount, 0);
}

function trimCompactDecimals(value: number, maxDecimals: number): string {
  return value.toFixed(maxDecimals).replace(/\.?0+$/, "");
}

export function formatSupporterSilver(silverAmount: number): string {
  const safe = Math.max(0, Number.isFinite(silverAmount) ? silverAmount : 0);
  if (safe === 0) {
    return `0 ${DONATION_UNIT}`;
  }
  if (safe < 1_000) {
    return `${Math.round(safe)} ${DONATION_UNIT}`;
  }
  if (safe < 1_000_000) {
    return `${trimCompactDecimals(safe / 1_000, 1)}K ${DONATION_UNIT}`;
  }
  if (safe < 1_000_000_000) {
    return `${trimCompactDecimals(safe / 1_000_000, 2)}M ${DONATION_UNIT}`;
  }
  return `${trimCompactDecimals(safe / 1_000_000_000, 2)}B ${DONATION_UNIT}`;
}

export function formatExactSupporterSilver(
  silverAmount: number,
  language: Language,
): string {
  const safe = Math.max(0, Math.round(Number.isFinite(silverAmount) ? silverAmount : 0));
  const grouped = safe.toLocaleString(language === "es" ? "es-ES" : "en-US");
  return `${grouped} ${DONATION_UNIT}`;
}
