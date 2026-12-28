import type { CSSProperties } from "react";
import type { Game, Profile } from "../../shared/types";
import { avatarGradient, classNames, initials } from "../lib/format";

export function MashForgeMark({ size = 28, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="64" height="64" rx="16" fill="#EA580C" />
      <path
        d="M12 50V16c0-1.7 1.3-3 3-3h4.2c1.2 0 2.3.7 2.8 1.8L32 36.2l9.9-21.4c.5-1.1 1.6-1.8 2.8-1.8H49c1.7 0 3 1.3 3 3v34c0 1.7-1.3 3-3 3h-4.5c-1.7 0-3-1.3-3-3V27.8L35.2 44c-.5 1.1-1.6 1.8-2.8 1.8h-.8c-1.2 0-2.3-.7-2.8-1.8L22.5 27.8V50c0 1.7-1.3 3-3 3H15c-1.7 0-3-1.3-3-3z"
        fill="white"
      />
    </svg>
  );
}

export function MashForgeWordmark({ className = "", height = 24 }: { className?: string; height?: number }) {
  return (
    <span
      className={classNames("mashforge-wordmark", className)}
      style={{ fontSize: height, lineHeight: 1, display: "inline-flex", alignItems: "center" }}
      aria-label="MashForge"
    >
      <span
        style={{
          fontFamily: "var(--font-display)",
          fontWeight: 900,
          letterSpacing: "-0.045em",
          color: "#fff",
          fontSize: height,
          lineHeight: 1,
          display: "inline-block",
          transform: "scaleY(1.04)",
          transformOrigin: "left center",
        }}
      >
        MASHFORGE
      </span>
    </span>
  );
}

export function Avatar({
  profile,
  size = "md",
  presence,
  className = "",
  style,
}: {
  profile: Pick<Profile, "name" | "avatarColor" | "avatarEmoji"> & { status?: string };
  size?: "sm" | "md" | "lg" | "xl";
  presence?: "online" | "offline" | "lobby" | "playing" | boolean | null;
  className?: string;
  style?: CSSProperties;
}) {
  const emoji = profile.avatarEmoji?.trim();
  const color = profile.avatarColor || "#ea580c";
  const presenceClass =
    presence === true || presence === "online"
      ? "online"
      : presence === "lobby"
        ? "lobby"
        : presence === "playing"
          ? "playing"
          : presence === "offline" || presence === false
            ? ""
            : null;
  return (
    <span
      className={classNames("avatar", size, className)}
      style={{ background: avatarGradient(color), ...style }}
      title={profile.name}
    >
      <span className="avatar-inner">{emoji ? <span>{emoji}</span> : <span>{initials(profile.name)}</span>}</span>
      {presenceClass !== null && <span className={classNames("presence-dot", presenceClass)} />}
    </span>
  );
}

function coverHue(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % 360;
  return hash;
}

export function GameCover({
  game,
  className = "",
  showTitle = false,
}: {
  game: Pick<Game, "name" | "shortName" | "cover">;
  className?: string;
  showTitle?: boolean;
}) {
  const hue = coverHue(game.name || game.shortName || "game");
  return (
    <span
      className={classNames("game-cover", className)}
      title={game.name}
      style={{ "--cover-hue": hue } as CSSProperties}
    >
      <img
        src={game.cover}
        alt={game.name}
        loading="lazy"
        draggable={false}
        onError={(e) => {
          const el = e.currentTarget;
          el.style.display = "none";
          el.parentElement?.classList.add("game-cover-fallback");
        }}
      />
      <span className="game-cover-fallback-text">{initials(game.shortName || game.name)}</span>
      {showTitle && <span className="game-cover-title">{game.shortName || game.name}</span>}
    </span>
  );
}

export function Stars({ value, className = "" }: { value: number; className?: string }) {
  const rounded = Math.round((value || 0) * 10) / 10;
  return (
    <span className={classNames("stars", className)} title={`${rounded} out of 5`}>
      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 2.6l2.9 5.9 6.5.95-4.7 4.58 1.1 6.47L12 17.45 6.2 20.5l1.1-6.47L2.6 9.45l6.5-.95L12 2.6z" />
      </svg>
      <span>{rounded.toFixed(1)}</span>
    </span>
  );
}

export function GamePair({
  games,
  size = 22,
  max = 3,
}: {
  games: Pick<Game, "slug" | "name" | "shortName" | "cover">[];
  size?: number;
  max?: number;
}) {
  const shown = games.slice(0, max);
  return (
    <span className="game-pair" aria-label={games.map((g) => g.name).join(" + ")}>
      {shown.map((g, i) => (
        <span key={g.slug} className="game-pair-item" style={{ marginLeft: i === 0 ? 0 : -6, zIndex: max - i }}>
          <img
            src={g.cover}
            alt={g.shortName || g.name}
            style={{ width: size, height: size }}
            loading="lazy"
            onError={(e) => {
              e.currentTarget.style.visibility = "hidden";
            }}
          />
        </span>
      ))}
    </span>
  );
}
