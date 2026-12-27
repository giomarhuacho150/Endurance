import type { AppConfig } from "../types/pandora";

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

export const ALBION_AVATARS: readonly string[] = Array.from(
  { length: 18 },
  (_, idx) => `/assets/avatars/avatar-${String(idx + 1).padStart(2, "0")}.png`,
);

export const DEFAULT_PROFILE_BANNER = "/assets/default-banner.jpg";

export function isBuiltinAlbionAvatar(src: string | null | undefined): boolean {
  if (!src) return false;
  return /^\/assets\/avatars\/avatar-(0[1-9]|1[0-8])\.png$/.test(src.trim());
}

/**
 * Deterministically assigns one of the 18 official Albion portraits from character name
 * using FNV-1a 32-bit hashing so the same character always gets the same portrait.
 */
export function deterministicAlbionAvatar(
  name: string | null | undefined,
): string {
  const key = normalizeAvatarKey(name);
  if (!key) return ALBION_AVATARS[0];
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const index = (hash >>> 0) % ALBION_AVATARS.length;
  return ALBION_AVATARS[index];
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
