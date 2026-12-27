import {
  deterministicAlbionAvatar,
  getAvatarFrameImage,
  isPlainCircleAlbionAvatar,
  isRingedAlbionAvatar,
  normalizeAvatarFrame,
  playerInitials,
} from "../lib/avatar";
import type { AvatarFrameId } from "../types/pandora";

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
        className={`relative flex shrink-0 items-center justify-center rounded-full bg-[#161619] text-zinc-100 ring-1 ring-white/[0.12] ${className}`}
      >
        <span className="font-semibold">{playerInitials(playerName)}</span>
        {frameImgSrc && (
          <img
            src={frameImgSrc}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="pointer-events-none absolute inset-0 z-10 h-full w-full scale-[1.08] object-contain select-none"
          />
        )}
      </div>
    );
  }

  // Case 1: Official Albion PNG ring overlay active -> center portrait behind transparent ring aperture
  if (frameImgSrc) {
    const innerImgCls =
      plainCircle || preRinged
        ? "h-full w-full scale-[2.02] object-contain object-center select-none"
        : "h-full w-full object-cover object-center select-none";

    return (
      <div
        style={style}
        className={`relative inline-flex shrink-0 items-center justify-center bg-transparent drop-shadow-[0_6px_14px_rgba(0,0,0,0.68)] ${className}`}
      >
        <div className="relative h-full w-full scale-[1.08]">
          <div
            className="absolute overflow-hidden rounded-full bg-[#111113]"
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
            className="pointer-events-none absolute inset-0 z-10 h-full w-full object-contain select-none"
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
          className="h-full w-full scale-[1.04] object-contain object-center select-none"
        />
      </div>
    );
  }

  // Case 3: Frameless bare Albion portrait or custom photo -> crisp circle
  return (
    <div
      style={style}
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#111113] ring-1 ring-white/[0.14] drop-shadow-[0_6px_14px_rgba(0,0,0,0.6)] ${className}`}
    >
      <img
        src={resolved}
        alt={alt ?? playerName ?? "Player"}
        draggable={false}
        className={
          plainCircle
            ? "h-full w-full scale-[2.0] object-contain object-center select-none"
            : "h-full w-full object-cover object-center select-none"
        }
      />
    </div>
  );
}
