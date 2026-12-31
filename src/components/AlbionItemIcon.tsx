import { memo, type ComponentType } from "react";
import { FlaskConical, Gem, Package, Shield, Swords } from "lucide-react";
import { buildAlbionItemIconUrl } from "../lib/albionItems";

export { buildAlbionItemIconUrl };

interface AlbionItemIconProps {
  itemId: string;
  quality?: number;
  size?: number;
  alt?: string;
  hideTitle?: boolean;
  className?: string;
  fallbackIcon?: ComponentType<{ className?: string }>;
}

function categoryIcon(id: string) {
  if (/_(MAIN|2H|1H)_/i.test(id)) return Swords;
  if (/_(OFF|HEAD|ARMOR|SHOES|CAPE)_/i.test(id)) return Shield;
  if (/_POTION_/i.test(id)) return FlaskConical;
  if (/_(RUNE|SOUL|RELIC|ORE|GEM)\b/i.test(id)) return Gem;
  return Package;
}

export const AlbionItemIcon = memo(function AlbionItemIcon({
  itemId,
  quality = 1,
  size = 40,
  alt,
  hideTitle,
  className = "",
  fallbackIcon: FallbackIcon = categoryIcon(itemId),
}: AlbionItemIconProps) {
  const src = buildAlbionItemIconUrl(itemId, quality, size >= 36 ? 128 : 64);
  // A new keyed image starts transparent. The SVG stays visible while
  // loading, on a slow connection and on error. No timers or list re-renders.
  return (
    <span
      role="img"
      aria-label={alt || itemId}
      title={hideTitle ? undefined : alt || itemId}
      style={{ width: size, height: size }}
      className={`relative inline-grid shrink-0 place-items-center rounded-md border border-white/[0.08] bg-elevated text-zinc-400 ${className}`}
    >
      {src && (
        <img
          key={src}
          alt=""
          src={src}
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="peer absolute inset-0 size-full rounded-[inherit] object-contain opacity-0 data-[ready]:opacity-100"
          onLoad={({ currentTarget }) => {
            if (currentTarget.naturalWidth) currentTarget.dataset.ready = "1";
          }}
          onError={({ currentTarget }) => { delete currentTarget.dataset.ready; }}
        />
      )}
      <FallbackIcon className="size-1/2 peer-data-[ready]:invisible" />
    </span>
  );
});
