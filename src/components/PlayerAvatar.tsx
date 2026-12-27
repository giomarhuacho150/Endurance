import {
  deterministicAlbionAvatar,
  isBuiltinAlbionAvatar,
  playerInitials,
} from "../lib/avatar";

interface PlayerAvatarProps {
  src: string | null | undefined;
  playerName?: string | null;
  alt?: string;
  size?: number;
  className?: string;
}

/**
 * Renders either a custom uploaded avatar (full-bleed object-cover) or one of the 18
 * official Albion circular portraits (`/assets/avatars/avatar-01.png`..`avatar-18.png`).
 * Built-in Albion portraits sit centered inside a 256x256 transparent canvas (128x128 medallion),
 * so we apply a clean 1.9x scale over a cool obsidian-slate backing to frame the face crisply.
 */
export function PlayerAvatar({
  src,
  playerName,
  alt,
  size,
  className = "",
}: PlayerAvatarProps) {
  const resolved =
    src || (playerName ? deterministicAlbionAvatar(playerName) : null);
  const builtin = isBuiltinAlbionAvatar(resolved);

  const style = size ? { width: size, height: size } : undefined;

  if (!resolved) {
    return (
      <div
        style={style}
        className={`flex shrink-0 items-center justify-center bg-[#181F2C] text-zinc-100 ${className}`}
      >
        <span className="font-semibold">{playerInitials(playerName)}</span>
      </div>
    );
  }

  return (
    <div
      style={style}
      className={`relative shrink-0 overflow-hidden bg-[radial-gradient(circle_at_50%_38%,#1d2534_0%,#121721_65%,#0b0e14_100%)] ${className}`}
    >
      <img
        src={resolved}
        alt={alt ?? playerName ?? "Player"}
        draggable={false}
        className={
          builtin
            ? "h-full w-full scale-[1.9] object-contain object-center select-none"
            : "h-full w-full object-cover object-center select-none"
        }
      />
    </div>
  );
}
