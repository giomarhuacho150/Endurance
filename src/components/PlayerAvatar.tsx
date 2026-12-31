import {
  deterministicAlbionAvatar,
  getAvatarFrameImage,
  isPlainCircleAlbionAvatar,
  isRingedAlbionAvatar,
  normalizeAvatarFrame,
  playerInitials,
} from "../lib/avatar";
import type { AvatarFrameId } from "../types/endurance";

interface PlayerAvatarProps {
  src: string | null | undefined;
  playerName?: string | null;
  frame?: AvatarFrameId | null;
  alt?: string;
  size?: number;
  className?: string;
}

/**
 * Renders player avatars with authentic official Albion Online transparent PNG frames
 * extracted from the local game assets (`/assets/frames/frame-*.png`):
 * - When a real official Albion frame is active, any bare Albion face or custom uploaded
 *   photo sits seamlessly inside the circular aperture (`50%` diameter centered at `49.4%`)
 *   directly behind the crisp official PNG ring.
 * - Without a frame, bare Albion faces and custom photos render in a clean circular mask.
 */
export function PlayerAvatar({
  src,
  playerName,
  frame,
  alt,
  size,
  className = "",
}: PlayerAvatarProps) {
  const resolved =
    src || (playerName ? deterministicAlbionAvatar(playerName) : null);
  const activeFrame = normalizeAvatarFrame(frame);
  const frameImgSrc = getAvatarFrameImage(activeFrame);
  const plainCircle = isPlainCircleAlbionAvatar(resolved);
  const preRinged = isRingedAlbionAvatar(resolved);

  const style = size ? { width: size, height: size } : undefined;

  if (!resolved) {
    return (
      <div
        style={style}
        className={`relative flex shrink-0 items-center justify-center rounded-full bg-elevated text-zinc-100 ring-1 ring-white/[0.12] ${className}`}
      >
        <span className="font-semibold">{playerInitials(playerName)}</span>
        {frameImgSrc && (
          <img
            src={frameImgSrc}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="pointer-events-none absolute -inset-[4%] z-10 h-[108%] w-[108%] max-w-none object-contain select-none"
          />
        )}
      </div>
    );
  }

  // Case 1: Official Albion PNG ring overlay active -> center portrait behind transparent ring aperture
  // Size via layout bounds rather than CSS transform: scale(...) so WebKitGTK rasterizes native 256px texels directly.
  if (frameImgSrc) {
    const innerImgCls =
      plainCircle || preRinged
        ? "absolute -top-[50.2%] -left-[51%] h-[202%] w-[202%] max-w-none object-contain select-none"
        : "h-full w-full object-cover object-center select-none";

    return (
      <div
        style={style}
        className={`relative inline-flex shrink-0 items-center justify-center bg-transparent drop-shadow-[0_6px_14px_rgba(0,0,0,0.68)] ${className}`}
      >
        <div className="pointer-events-none absolute -inset-[4%] h-[108%] w-[108%]">
          <div
            className="absolute overflow-hidden rounded-full bg-surface"
            style={{
              width: "49.6%",
              height: "49.6%",
              top: "24.5%",
              left: "25.2%",
            }}
          >
            <img
              src={resolved}
              alt={alt ?? playerName ?? "Player"}
              draggable={false}
              className={innerImgCls}
            />
          </div>
          <img
            src={frameImgSrc}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="pointer-events-none absolute inset-0 z-10 h-full w-full max-w-none object-contain select-none"
          />
        </div>
      </div>
    );
  }

  // Case 2: Legacy pre-ringed portrait with no frame override -> float at 1:1
  if (preRinged) {
    return (
      <div
        style={style}
        className={`relative inline-flex shrink-0 items-center justify-center bg-transparent drop-shadow-[0_6px_14px_rgba(0,0,0,0.65)] ${className}`}
      >
        <img
          src={resolved}
          alt={alt ?? playerName ?? "Player"}
          draggable={false}
          className="absolute -inset-[2%] h-[104%] w-[104%] max-w-none object-contain select-none"
        />
      </div>
    );
  }

  // Case 3: Frameless bare Albion portrait or custom photo -> crisp circle
  return (
    <div
      style={style}
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface ring-1 ring-white/[0.14] drop-shadow-[0_6px_14px_rgba(0,0,0,0.6)] ${className}`}
    >
      <img
        src={resolved}
        alt={alt ?? playerName ?? "Player"}
        draggable={false}
        className={
          plainCircle
            ? "absolute -top-[49.2%] -left-1/2 h-[200%] w-[200%] max-w-none object-contain select-none"
            : "h-full w-full object-cover object-center select-none"
        }
      />
    </div>
  );
}
