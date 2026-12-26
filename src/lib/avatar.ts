const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_DIMENSION = 160;

/**
 * Reads a user-selected PNG/JPG/WebP image, center-crops it to a square,
 * resizes to <=160px, and returns a compact data URL suitable for local config storage.
 */
export function processAvatarFile(file: File): Promise<string> {
  if (!ALLOWED_MIME.has(file.type)) {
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
        const target = Math.min(MAX_DIMENSION, side);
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

export function playerInitials(name: string | null | undefined): string {
  const clean = (name ?? "").trim();
  if (!clean) return "P";
  const parts = clean.split(/[\s_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}
