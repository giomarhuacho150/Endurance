import type { Language, PlayerCombatEntry } from "../types/endurance";

export interface HistoricalWeapon {
  weapon: string;
  usages: number;
  average_item_power: number;
  kill_fame: number;
  death_fame: number;
  kills: number;
  deaths: number;
  assists: number;
  fame_ratio: number | null;
  win_rate: number;
}

export interface TopWeaponStat {
  familyKey: string;
  sampleItemId: string;
  baseItemId: string;
  quality: number;
  uses: number;
  kills: number;
  deaths: number;
  winRate: number;
  assists: number | null;
  killFame: number;
  deathFame: number;
  fameRatio: number | null;
  averageIp: number;
}

export function historicalWeapon(row: HistoricalWeapon): TopWeaponStat {
  return {
    familyKey: weaponFamilyKey(row.weapon),
    sampleItemId: row.weapon,
    baseItemId: row.weapon,
    quality: 1,
    uses: row.usages,
    kills: row.kills,
    deaths: row.deaths,
    assists: row.assists,
    winRate: Math.round(row.win_rate * 100),
    killFame: row.kill_fame,
    deathFame: row.death_fame,
    fameRatio: row.fame_ratio,
    averageIp: Math.round(row.average_item_power),
  };
}

function extractTier(itemId: string): number {
  const m = itemId.match(/^T([1-8])_/i);
  return m ? Number(m[1]) : 0;
}

function extractEnchant(itemId: string): number {
  const m = itemId.match(/@([1-4])$/);
  return m ? Number(m[1]) : 0;
}

export function weaponFamilyKey(itemId: string): string {
  return itemId
    .trim()
    .toUpperCase()
    .replace(/^T[1-8]_/, "")
    .replace(/@[1-4]$/, "");
}

export function combatWeapon(c: PlayerCombatEntry): string | null {
  const id = (
    c.player_weapon?.trim() || c.player_equipment?.MainHand?.Type?.trim()
  )?.toUpperCase();
  if (!id || !Number.isFinite(c.player_item_power) || c.player_item_power <= 2)
    return null;
  return /^T[1-8]_(MAIN|2H|1H)_(?!(?:UNARMED|EMPTY|NONE|FISTS)(?:@|$))[A-Z0-9_]+(?:@[1-4])?$/.test(
    id,
  )
    ? id
    : null;
}

export function computeTopWeapons(
  combats: PlayerCombatEntry[],
  limit = 5,
): TopWeaponStat[] {
  const map = new Map<
    string,
    {
      sampleItemId: string;
      quality: number;
      score: number;
      kills: number;
      deaths: number;
      killFame: number;
      deathFame: number;
      power: number;
    }
  >();

  for (const c of combats) {
    const id = combatWeapon(c);
    if (!id) continue;
    const key = weaponFamilyKey(id);
    const score = extractTier(id) * 10 + extractEnchant(id);
    const row = map.get(key) ?? {
      sampleItemId: id,
      quality: 1,
      score: 0,
      kills: 0,
      deaths: 0,
      killFame: 0,
      deathFame: 0,
      power: 0,
    };
    if (score > row.score) {
      row.sampleItemId = id;
      row.quality =
        c.player_weapon_quality || c.player_equipment?.MainHand?.Quality || 1;
      row.score = score;
    }
    if (c.outcome === "kill") {
      row.kills++;
      row.killFame += c.fame;
    } else {
      row.deaths++;
      row.deathFame += c.fame;
    }
    row.power += c.player_item_power;
    map.set(key, row);
  }

  return Array.from(map.entries())
    .map(
      ([
        familyKey,
        { sampleItemId, quality, kills, deaths, killFame, deathFame, power },
      ]) => {
        const uses = kills + deaths;
        return {
          familyKey,
          sampleItemId,
          baseItemId: sampleItemId.split("@")[0],
          quality,
          uses,
          kills,
          deaths,
          killFame,
          deathFame,
          assists: null, // GameInfo's recent feed only covers kills and deaths.
          fameRatio: deathFame ? killFame / deathFame : null,
          averageIp: Math.round(power / uses),
          winRate: Math.round((kills / uses) * 100),
        };
      },
    )
    .sort(
      (a, b) => b.uses - a.uses || b.winRate - a.winRate || b.kills - a.kills,
    )
    .slice(0, limit);
}

const ES_TIER_SUFFIXES = [
  /\s+del\s+gran\s+maestro$/i,
  /\s+de\s+gran\s+maestro$/i,
  /\s+del\s+principiante$/i,
  /\s+del\s+jornalero$/i,
  /\s+del\s+adepto$/i,
  /\s+del\s+experto$/i,
  /\s+del\s+maestro$/i,
  /\s+del\s+anciano$/i,
  /\s+de\s+anciano$/i,
];

const EN_TIER_PREFIXES = [
  /^Novice's\s+/i,
  /^Journeyman's\s+/i,
  /^Adept's\s+/i,
  /^Expert's\s+/i,
  /^Master's\s+/i,
  /^Grandmaster's\s+/i,
  /^Elder's\s+/i,
];

export function shortenWeaponName(fullName: string, lang: Language): string {
  let clean = fullName.trim().replace(/\s+\.[1-4]$/, "");
  if (lang === "es") {
    for (const re of ES_TIER_SUFFIXES) {
      clean = clean.replace(re, "");
    }
  } else {
    for (const re of EN_TIER_PREFIXES) {
      clean = clean.replace(re, "");
    }
  }
  return clean.trim() || fullName.trim();
}

const FALLBACK_WEAPON_NAMES: Record<string, { es: string; en: string }> = {
  // Swords
  MAIN_SWORD: { es: "Espada ancha", en: "Broadsword" },
  "2H_CLAYMORE": { es: "Claymore", en: "Claymore" },
  "2H_DUALSWORD": { es: "Espadas dobles", en: "Dual Swords" },
  MAIN_SCIMITAR_MORGANA: { es: "Hoja de clarente", en: "Clarent Blade" },
  "2H_CLEAVER_HELL": { es: "Espada tallada", en: "Carving Sword" },
  "2H_DUALSCIMITAR_UNDEAD": { es: "Par de galatinas", en: "Galatine Pair" },
  "2H_CLAYMORE_AVALON": { es: "Creador de reyes", en: "Kingmaker" },
  MAIN_SWORD_CRYSTAL: { es: "Hoja infinita", en: "Infinity Blade" },
  // Axes
  MAIN_AXE: { es: "Hacha de batalla", en: "Battleaxe" },
  "2H_AXE": { es: "Gran hacha", en: "Greataxe" },
  "2H_HALBERD": { es: "Alabarda", en: "Halberd" },
  "2H_HALBERD_MORGANA": { es: "Llamacarroñas", en: "Carrioncaller" },
  "2H_SCYTHE_HELL": { es: "Guadaña infernal", en: "Infernal Scythe" },
  "2H_DUALAXE_KEEPER": { es: "Patas de oso", en: "Bear Paws" },
  "2H_AXE_AVALON": { es: "Romperreinos", en: "Realmbreaker" },
  // Maces
  MAIN_MACE: { es: "Maza", en: "Mace" },
  "2H_MACE": { es: "Maza pesada", en: "Heavy Mace" },
  "2H_FLAIL": { es: "Estrella de la mañana", en: "Morning Star" },
  MAIN_ROCKMACE_KEEPER: { es: "Maza de roca", en: "Bedrock Mace" },
  MAIN_MACE_HELL: { es: "Maza íncubo", en: "Incubus Mace" },
  "2H_MACE_MORGANA": { es: "Maza de Camlann", en: "Camlann Mace" },
  "2H_DUALMACE_AVALON": { es: "Guardianes de juramentos", en: "Oathkeepers" },
  // Hammers
  MAIN_HAMMER: { es: "Martillo", en: "Hammer" },
  "2H_POLEHAMMER": { es: "Martillo de asta", en: "Polehammer" },
  "2H_HAMMER": { es: "Gran martillo", en: "Great Hammer" },
  "2H_HAMMER_UNDEAD": { es: "Martillo de tumba", en: "Tombhammer" },
  "2H_DUALHAMMER_HELL": { es: "Martillos de forja", en: "Forge Hammers" },
  "2H_RAM_KEEPER": { es: "Guardián de arboleda", en: "Grovekeeper" },
  "2H_HAMMER_AVALON": { es: "Mano de justicia", en: "Hand of Justice" },
  // Spears
  MAIN_SPEAR: { es: "Lanza", en: "Spear" },
  "2H_SPEAR": { es: "Pica", en: "Pike" },
  "2H_GLAIVE": { es: "Guja", en: "Glaive" },
  MAIN_SPEAR_KEEPER: { es: "Lanza de garza", en: "Heron Spear" },
  "2H_HARPOON_HELL": { es: "Cazador de espíritus", en: "Spirithunter" },
  "2H_TRIDENT_UNDEAD": { es: "Lanza trinidad", en: "Trinity Spear" },
  MAIN_SPEAR_LANCE_AVALON: { es: "Alba", en: "Daybreaker" },
  // Daggers
  MAIN_DAGGER: { es: "Daga", en: "Dagger" },
  "2H_DAGGERPAIR": { es: "Par de dagas", en: "Dagger Pair" },
  "2H_CLAWPAIR": { es: "Garras", en: "Claws" },
  MAIN_RAPIER_MORGANA: { es: "Sangradora", en: "Bloodletter" },
  "2H_DUALSICKLE_UNDEAD": { es: "Colmillo demoníaco", en: "Demonfang" },
  "2H_DAGGER_KATAR_AVALON": { es: "Furia de las sombras", en: "Bridle Fury" },
  "2H_IRONGAUNTLETS_HELL": { es: "Dadores de muerte", en: "Deathgivers" },
  // Quarterstaffs
  "2H_QUARTERSTAFF": { es: "Bastón", en: "Quarterstaff" },
  "2H_IRONCLADEDSTAFF": { es: "Bastón acorazado", en: "Iron-clad Staff" },
  "2H_DOUBLEBLADEDSTAFF": { es: "Bastón doble filo", en: "Double Bladed" },
  "2H_COMBATSTAFF_MORGANA": { es: "Monje negro", en: "Black Monk" },
  "2H_TWINSCYTHE_HELL": { es: "Guadaña de almas", en: "Soulscythe" },
  "2H_ROCKSTAFF_KEEPER": { es: "Bastón de equilibrio", en: "Staff of Balance" },
  "2H_QUARTERSTAFF_AVALON": { es: "Buscador del Grial", en: "Grailseeker" },
  // War Gloves
  "2H_KNUCKLES_SET1": { es: "Guantes de pelea", en: "Brawler Gloves" },
  "2H_KNUCKLES_SET2": { es: "Brazales de batalla", en: "Battle Bracers" },
  "2H_KNUCKLES_SET3": { es: "Guanteletes con pinchos", en: "Spiked Gauntlets" },
  "2H_KNUCKLES_KEEPER": { es: "Zarpa de oso", en: "Ursine Maulers" },
  "2H_KNUCKLES_HELL": { es: "Manos infernales", en: "Hellfire Hands" },
  "2H_KNUCKLES_MORGANA": { es: "Cestus golpeacuervos", en: "Ravenstrike" },
  "2H_KNUCKLES_AVALON": { es: "Puños de Avalon", en: "Fists of Avalon" },
  // Bows
  "2H_BOW": { es: "Arco", en: "Bow" },
  "2H_WARBOW": { es: "Arco de guerra", en: "Warbow" },
  "2H_LONGBOW": { es: "Arco largo", en: "Longbow" },
  "2H_LONGBOW_UNDEAD": { es: "Arco susurrante", en: "Whispering Bow" },
  "2H_BOW_HELL": { es: "Arco gimiente", en: "Wailing Bow" },
  "2H_BOW_KEEPER": { es: "Arco de Badon", en: "Bow of Badon" },
  "2H_BOW_AVALON": { es: "Perforanieblas", en: "Mistpiercer" },
  // Crossbows
  "2H_CROSSBOW": { es: "Ballesta", en: "Crossbow" },
  "2H_CROSSBOWLARGE": { es: "Ballesta pesada", en: "Heavy Crossbow" },
  MAIN_1HCROSSBOW: { es: "Ballesta ligera", en: "Light Crossbow" },
  "2H_REPEATINGCROSSBOW_UNDEAD": {
    es: "Repetidora lloresa",
    en: "Weeping Repeater",
  },
  "2H_DUALCROSSBOW_HELL": { es: "Lanzavirotes", en: "Boltcasters" },
  "2H_CROSSBOWLARGE_MORGANA": { es: "Ballesta de asedio", en: "Siegebow" },
  "2H_CROSSBOW_CANNON_AVALON": {
    es: "Moldeador de energía",
    en: "Energy Shaper",
  },
  // Staves (Fire, Frost, Arcane, Holy, Nature, Cursed)
  MAIN_FIRESTAFF: { es: "Báculo ígneo", en: "Fire Staff" },
  "2H_FIRESTAFF": { es: "Gran báculo ígneo", en: "Great Fire Staff" },
  "2H_INFERNOSTAFF": { es: "Báculo infernal", en: "Infernal Staff" },
  MAIN_FIRESTAFF_KEEPER: { es: "Báculo fuego salvaje", en: "Wildfire Staff" },
  "2H_FIRESTAFF_HELL": { es: "Báculo azufre", en: "Brimstone Staff" },
  "2H_INFERNOSTAFF_MORGANA": { es: "Báculo llameante", en: "Blazing Staff" },
  "2H_FIRE_RINGPAIR_AVALON": { es: "Cantor del alba", en: "Dawnsong" },
  MAIN_FROSTSTAFF: { es: "Báculo gélido", en: "Frost Staff" },
  "2H_FROSTSTAFF": { es: "Gran báculo gélido", en: "Great Frost Staff" },
  "2H_GLACIALSTAFF": { es: "Báculo glacial", en: "Glacial Staff" },
  MAIN_FROSTSTAFF_KEEPER: { es: "Escarcha", en: "Hoarfrost Staff" },
  "2H_ICEGAUNTLETS_HELL": { es: "Carámbano", en: "Icicle Staff" },
  "2H_ICECRYSTAL_UNDEAD": { es: "Prisma permafrost", en: "Permafrost Prism" },
  MAIN_FROSTSTAFF_AVALON: { es: "Aullido frío", en: "Chillhowl" },
  MAIN_ARCANESTAFF: { es: "Báculo arcano", en: "Arcane Staff" },
  "2H_ARCANESTAFF": { es: "Gran arcano", en: "Great Arcane" },
  "2H_ENIGMATICSTAFF": { es: "Báculo enigmático", en: "Enigmatic Staff" },
  MAIN_ARCANESTAFF_UNDEAD: { es: "Brujería", en: "Witchwork Staff" },
  "2H_ARCANESTAFF_HELL": { es: "Báculo oculto", en: "Occult Staff" },
  "2H_ENIGMATICORB_MORGANA": { es: "Locus malévolo", en: "Malevolent Locus" },
  "2H_ARCANE_RINGPAIR_AVALON": { es: "Canción del ocaso", en: "Evensong" },
  MAIN_HOLYSTAFF: { es: "Báculo sagrado", en: "Holy Staff" },
  "2H_HOLYSTAFF": { es: "Gran sagrado", en: "Great Holy" },
  "2H_DIVINESTAFF": { es: "Báculo divino", en: "Divine Staff" },
  MAIN_HOLYSTAFF_MORGANA: { es: "Toque de vida", en: "Lifetouch Staff" },
  "2H_HOLYSTAFF_HELL": { es: "Báculo caído", en: "Fallen Staff" },
  "2H_HOLYSTAFF_UNDEAD": { es: "Redención", en: "Redemption Staff" },
  MAIN_HOLYSTAFF_AVALON: { es: "Santificador", en: "Hallowfall" },
  MAIN_NATURESTAFF: { es: "Báculo natural", en: "Nature Staff" },
  "2H_NATURESTAFF": { es: "Gran natural", en: "Great Nature" },
  "2H_WILDSTAFF": { es: "Báculo salvaje", en: "Wild Staff" },
  MAIN_NATURESTAFF_KEEPER: { es: "Báculo druídico", en: "Druidic Staff" },
  "2H_NATURESTAFF_HELL": { es: "Báculo plaga", en: "Blight Staff" },
  "2H_NATURESTAFF_KEEPER": { es: "Báculo desenfrenado", en: "Rampant Staff" },
  MAIN_NATURESTAFF_AVALON: { es: "Raíz férrea", en: "Ironroot Staff" },
  MAIN_CURSEDSTAFF: { es: "Báculo maldito", en: "Cursed Staff" },
  "2H_CURSEDSTAFF": { es: "Gran maldito", en: "Great Cursed" },
  "2H_DEMONICSTAFF": { es: "Báculo demoníaco", en: "Demonic Staff" },
  MAIN_CURSEDSTAFF_UNDEAD: { es: "Maldición vital", en: "Lifecurse Staff" },
  "2H_SKULLORB_HELL": { es: "Cráneo maldito", en: "Cursed Skull" },
  "2H_CURSEDSTAFF_MORGANA": { es: "Báculo condena", en: "Damnation Staff" },
  MAIN_CURSEDSTAFF_AVALON: { es: "Invocador sombras", en: "Shadowcaller" },
  // Shapeshifter
  "2H_SHAPESHIFTER_SET1": { es: "Bastón rondador", en: "Prowling Staff" },
  "2H_SHAPESHIFTER_SET2": { es: "Bastón raíz", en: "Rootbound Staff" },
  "2H_SHAPESHIFTER_SET3": { es: "Bastón primitivo", en: "Primal Staff" },
  "2H_SHAPESHIFTER_MORGANA": { es: "Luna sangrienta", en: "Bloodmoon Staff" },
  "2H_SHAPESHIFTER_HELL": { es: "Engendro infernal", en: "Hellspawn Staff" },
  "2H_SHAPESHIFTER_KEEPER": { es: "Runa terrestre", en: "Earthrune Staff" },
  "2H_SHAPESHIFTER_AVALON": { es: "Invocador de luz", en: "Lightcaller" },
};

export function fallbackShortWeaponName(
  familyKey: string,
  lang: Language,
): string {
  const exact = FALLBACK_WEAPON_NAMES[familyKey];
  if (exact) return exact[lang];

  const cleaned = familyKey
    .replace(/^(2H|MAIN|1H)_/, "")
    .replace(/_(HELL|MORGANA|UNDEAD|KEEPER|AVALON|CRYSTAL|SET[1-4])$/, "")
    .replace(/_/g, " ")
    .toLowerCase();

  return cleaned
    .split(" ")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}
