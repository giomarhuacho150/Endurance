import type { AppConfig, AvatarFrameId } from "../types/endurance";

const ALLOWED_AVATAR_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);
const ALLOWED_BANNER_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const MAX_AVATAR_DIMENSION = 160;
const MAX_BANNER_WIDTH = 1600;
const MAX_BANNER_HEIGHT = 640;
const MAX_GIF_BANNER_BYTES = 4_000_000;
const LOCAL_FRAMES_STORAGE_KEY = "endurance_avatar_frames_v1";

export interface AvatarFrameMeta {
  id: AvatarFrameId;
  labelEs: string;
  labelEn: string;
  image: string | null;
}

export const AVATAR_FRAMES: readonly AvatarFrameMeta[] = [
  { id: "none", labelEs: "Sin marco", labelEn: "No frame", image: null },
  {
    id: "top1",
    labelEs: "Top 1",
    labelEn: "Top 1",
    image: "/assets/frames/frame-top1.png",
  },
  {
    id: "top2",
    labelEs: "Top 2",
    labelEn: "Top 2",
    image: "/assets/frames/frame-top2.png",
  },
  {
    id: "top3",
    labelEs: "Top 3",
    labelEn: "Top 3",
    image: "/assets/frames/frame-top3.png",
  },
  {
    id: "crystal",
    labelEs: "Cristal",
    labelEn: "Crystal",
    image: "/assets/frames/frame-crystal.png",
  },
  {
    id: "crucible",
    labelEs: "Crisol",
    labelEn: "Crucible",
    image: "/assets/frames/frame-crucible.png",
  },
  {
    id: "arena",
    labelEs: "Arena",
    labelEn: "Arena",
    image: "/assets/frames/frame-arena.png",
  },
];

const VALID_FRAME_IDS = new Set<string>(AVATAR_FRAMES.map((f) => f.id));

const FRAME_IMAGE_BY_ID: Record<AvatarFrameId, string | null> =
  AVATAR_FRAMES.reduce(
    (acc, item) => {
      acc[item.id] = item.image;
      return acc;
    },
    {} as Record<AvatarFrameId, string | null>,
  );

export function getAvatarFrameImage(
  frame: AvatarFrameId | null | undefined,
): string | null {
  if (!frame) return null;
  return FRAME_IMAGE_BY_ID[normalizeAvatarFrame(frame)] ?? null;
}

export function normalizeAvatarFrame(
  raw: string | null | undefined,
): AvatarFrameId {
  const clean = (raw ?? "").trim().toLowerCase();
  if (VALID_FRAME_IDS.has(clean)) {
    return clean as AvatarFrameId;
  }
  return "none";
}

/**
 * Official female GvG Season Albion Online portraits (`public/assets/avatars/female/`).
 */
export const ALBION_FEMALE_AVATARS: readonly string[] = [
  "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_04.png",
  "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_14_CRYSTAL.png",
  "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_17_CRYSTAL.png",
  "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_19_CRYSTAL.png",
  "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_20_CRYSTAL.png",
  "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_21_CRYSTAL.png",
  "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_22_SILVER.png",
  "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_25_CRYSTAL.png",
  "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_AVALON_INVASION.png",
  "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_ENERGY_RUSH_CRYSTAL.png",
];

const FEMALE_AVATAR_SET = new Set<string>(ALBION_FEMALE_AVATARS);

/**
 * Clean bare Albion Online faces only (excluding the 6 ringed duplicates 06..11,
 * whose official rings live in `/assets/frames/frame-*.png`), plus the 10 female
 * GvG Season portraits.
 */
export const ALBION_BARE_AVATARS: readonly string[] = [
  "/assets/avatars/avatar-01.png",
  "/assets/avatars/avatar-02.png",
  "/assets/avatars/avatar-03.png",
  "/assets/avatars/avatar-04.png",
  "/assets/avatars/avatar-05.png",
  "/assets/avatars/avatar-12.png",
  "/assets/avatars/avatar-13.png",
  "/assets/avatars/avatar-14.png",
  "/assets/avatars/avatar-15.png",
  "/assets/avatars/avatar-16.png",
  "/assets/avatars/avatar-17.png",
  "/assets/avatars/avatar-18.png",
  ...ALBION_FEMALE_AVATARS,
];

export const ALBION_AVATARS: readonly string[] = ALBION_BARE_AVATARS;

export const DEFAULT_AVATAR_FRAME: AvatarFrameId = "arena";
export const DEFAULT_PROFILE_BANNER = "/assets/banners/banner-17.jpg";

export function isBuiltinAlbionAvatar(src: string | null | undefined): boolean {
  if (!src) return false;
  const trimmed = src.trim();
  return (
    /^\/assets\/avatars\/avatar-(0[1-9]|1[0-8])\.png$/.test(trimmed) ||
    FEMALE_AVATAR_SET.has(trimmed)
  );
}

/**
 * Avatars 06..11 already include official Albion full-canvas rank rings around the portrait.
 */
export function isRingedAlbionAvatar(src: string | null | undefined): boolean {
  if (!src) return false;
  return /^\/assets\/avatars\/avatar-(0[6-9]|1[0-1])\.png$/.test(src.trim());
}

/**
 * Avatars 01..05 and 12..18 are centered 128px circular faces inside a 256px transparent PNG.
 */
export function isPlainCircleAlbionAvatar(
  src: string | null | undefined,
): boolean {
  return isBuiltinAlbionAvatar(src) && !isRingedAlbionAvatar(src);
}

function readLocalAvatarFrames(): Record<string, AvatarFrameId> {
  try {
    const raw = localStorage.getItem(LOCAL_FRAMES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, AvatarFrameId> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") {
        if (VALID_FRAME_IDS.has(v.trim().toLowerCase())) out[k] = normalizeAvatarFrame(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveLocalAvatarFrame(
  playerName: string | null | undefined,
  frame: AvatarFrameId,
): void {
  const key = normalizeAvatarKey(playerName);
  if (!key) return;
  try {
    const current = readLocalAvatarFrames();
    current[key] = frame;
    localStorage.setItem(LOCAL_FRAMES_STORAGE_KEY, JSON.stringify(current));
  } catch {
    /* ignore storage quota issues */
  }
}

export function resolvePlayerAvatarFrame(
  config: AppConfig,
  playerName: string | null | undefined,
): AvatarFrameId {
  const key = normalizeAvatarKey(playerName);
  if (!key) return "none";
  const fromConfig = config.player_avatar_frames?.[key];
  if (fromConfig) {
    return normalizeAvatarFrame(fromConfig);
  }
  const localMap = readLocalAvatarFrames();
  return localMap[key] ?? DEFAULT_AVATAR_FRAME;
}

/**
 * Deterministically assigns one of the 12 bare official Albion portraits from character name
 * using FNV-1a 32-bit hashing so the same character always gets the same portrait.
 */
export function deterministicAlbionAvatar(
  name: string | null | undefined,
): string {
  const key = normalizeAvatarKey(name);
  if (!key) return ALBION_BARE_AVATARS[0];
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const index = (hash >>> 0) % ALBION_BARE_AVATARS.length;
  return ALBION_BARE_AVATARS[index];
}

/**
 * Reads a user-selected PNG/JPG/WebP image, center-crops it to a square,
 * resizes to <=160px, and returns a compact data URL suitable for local config storage.
 */
export function processAvatarFile(file: File): Promise<string> {
  if (!ALLOWED_AVATAR_MIME.has(file.type)) {
    return Promise.reject(
      new Error("Formato no admitido. Usa PNG, JPG o WebP."),
    );
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer la imagen."));
    reader.onload = () => {
      const src = typeof reader.result === "string" ? reader.result : "";
      if (!src) {
        reject(new Error("Archivo de imagen vacío."));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error("Imagen inválida o corrupta."));
      img.onload = () => {
        const side = Math.min(img.width, img.height);
        const sx = Math.floor((img.width - side) / 2);
        const sy = Math.floor((img.height - side) / 2);
        const target = Math.min(MAX_AVATAR_DIMENSION, side);
        const canvas = document.createElement("canvas");
        canvas.width = target;
        canvas.height = target;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(src);
          return;
        }
        ctx.drawImage(img, sx, sy, side, side, 0, 0, target, target);
        const webp = canvas.toDataURL("image/webp", 0.88);
        if (webp.startsWith("data:image/webp;base64,")) {
          resolve(webp);
          return;
        }
        resolve(canvas.toDataURL("image/png"));
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Reads a profile banner image (PNG, JPG, WebP) or animated GIF.
 * Animated GIFs are preserved intact (up to 4 MB); static images are downscaled smoothly
 * to fit local storage cleanly without sacrificing crispness.
 */
export function processBannerFile(file: File): Promise<string> {
  if (!ALLOWED_BANNER_MIME.has(file.type)) {
    return Promise.reject(
      new Error("Formato no admitido. Usa PNG, JPG, WebP o GIF."),
    );
  }
  if (file.type === "image/gif") {
    if (file.size > MAX_GIF_BANNER_BYTES) {
      return Promise.reject(
        new Error("El GIF supera el límite de 4 MB para la portada local."),
      );
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("No se pudo leer el GIF."));
      reader.onload = () => {
        const src = typeof reader.result === "string" ? reader.result : "";
        if (!src.startsWith("data:image/gif;base64,")) {
          reject(new Error("GIF inválido."));
          return;
        }
        resolve(src);
      };
      reader.readAsDataURL(file);
    });
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer la imagen."));
    reader.onload = () => {
      const src = typeof reader.result === "string" ? reader.result : "";
      if (!src) {
        reject(new Error("Archivo de imagen vacío."));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error("Imagen inválida o corrupta."));
      img.onload = () => {
        const scale = Math.min(
          1,
          MAX_BANNER_WIDTH / Math.max(1, img.width),
          MAX_BANNER_HEIGHT / Math.max(1, img.height),
        );
        const targetW = Math.max(1, Math.round(img.width * scale));
        const targetH = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(src);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const webp = canvas.toDataURL("image/webp", 0.86);
        if (webp.startsWith("data:image/webp;base64,")) {
          resolve(webp);
          return;
        }
        resolve(canvas.toDataURL("image/jpeg", 0.86));
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

export function playerInitials(name: string | null | undefined): string {
  const clean = (name ?? "").trim();
  if (!clean) return "P";
  const parts = clean.split(/[\s_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function normalizeAvatarKey(name: string | null | undefined): string {
  return (name ?? "").trim().toLowerCase();
}

/**
 * Returns the explicitly saved avatar (either uploaded image or chosen Albion portrait),
 * or `null` if the character uses the deterministic default portrait.
 */
export function resolveCustomPlayerAvatar(
  config: AppConfig,
  playerName: string | null | undefined,
): string | null {
  const key = normalizeAvatarKey(playerName);
  if (!key) return null;

  const scoped = config.player_avatars?.[key];
  if (typeof scoped === "string" && scoped.trim().length > 0) {
    return scoped;
  }

  const hasScopedEntries =
    config.player_avatars && Object.keys(config.player_avatars).length > 0;
  if (
    !hasScopedEntries &&
    config.player_avatar &&
    normalizeAvatarKey(config.player_name) === key
  ) {
    return config.player_avatar;
  }

  return null;
}

/**
 * Resolves the active display avatar for a character:
 * custom uploaded image or chosen built-in portrait, falling back deterministically
 * to one of the 18 official Albion portraits by character name.
 */
export function resolvePlayerAvatar(
  config: AppConfig,
  playerName: string | null | undefined,
): string | null {
  const key = normalizeAvatarKey(playerName);
  if (!key) return null;
  const saved = resolveCustomPlayerAvatar(config, playerName);
  if (saved) return saved;
  return deterministicAlbionAvatar(playerName);
}
