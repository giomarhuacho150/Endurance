import { memo, useEffect, useState, type ComponentType } from "react";
import { Package } from "lucide-react";

interface AlbionItemIconProps {
  itemId: string;
  quality?: number;
  size?: number;
  alt?: string;
  className?: string;
  fallbackIcon?: ComponentType<{ className?: string }>;
}

export function buildAlbionItemIconUrl(
  itemId: string,
  quality = 1,
  renderSize = 128,
): string {
  const cleanId = encodeURIComponent(itemId.trim().toUpperCase());
  const q = Math.min(5, Math.max(1, Math.trunc(quality || 1)));
  const px = renderSize > 64 ? 128 : 64;
  return `https://render.albiononline.com/v1/item/${cleanId}.png?quality=${q}&size=${px}`;
}

export const AlbionItemIcon = memo(function AlbionItemIcon({
  itemId,
  quality = 1,
  size = 40,
  alt,
  className = "",
  fallbackIcon: FallbackIcon = Package,
}: AlbionItemIconProps) {
  const renderSize = size >= 36 ? 128 : 64;
  const src = buildAlbionItemIconUrl(itemId, quality, renderSize);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const tierMatch = itemId.trim().toUpperCase().match(/^T([1-8])_/);
  const tierBadge = tierMatch ? `T${tierMatch[1]}` : null;

  if (failed || !itemId.trim()) {
    return (
      <div
        style={{ width: size, height: size }}
        className={`flex shrink-0 flex-col items-center justify-center rounded-md border border-white/[0.08] bg-[#161619] text-zinc-400 ${className}`}
        title={alt ?? itemId}
      >
        <FallbackIcon className="h-1/2 w-1/2" />
        {tierBadge && size >= 44 && (
          <span className="tabular-nums mt-0.5 text-[10px] font-semibold leading-none text-zinc-300">
            {tierBadge}
          </span>
        )}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt ?? itemId}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      style={{ width: size, height: size }}
      className={`shrink-0 rounded-md border border-white/[0.08] bg-[#161619] object-contain ${className}`}
    />
  );
});
