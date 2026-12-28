import { useId, type CSSProperties } from "react";
import type { Game, Profile } from "../../shared/types";
import { avatarGradient, classNames, initials } from "../lib/format";

export function MashForgeMark({ size = 28, className = "" }: { size?: number; className?: string }) {
  const gradientId = useId().replace(/:/g, "");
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
      <defs>
        <linearGradient id={gradientId} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FF9A4D" />
          <stop offset="0.55" stopColor="#FF6B1A" />
          <stop offset="1" stopColor="#C2410C" />
        </linearGradient>
      </defs>
      <rect x="3" y="3" width="58" height="58" rx="16" fill={`url(#${gradientId})`} stroke="rgba(255,255,255,0.18)" strokeWidth="1.5" />
      <path d="M4 22C4 19.8 5.8 18 8 18H52C53.1 18 54 18.9 54 20V23C54 24.1 53.1 25 52 25H42V34H48C50.2 34 52 35.8 52 38V40C52 42.2 50.2 44 48 44H16C13.8 44 12 42.2 12 40V38C12 35.8 13.8 34 16 34H22V25H8C5.8 25 4 23.2 4 22Z" fill="#1A120C" />
      <path d="M49 10.5 50.7 14.3 54.5 16 50.7 17.7 49 21.5 47.3 17.7 43.5 16 47.3 14.3 49 10.5Z" fill="#FFF7ED" />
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
          fontWeight: 800,
          letterSpacing: "0.015em",
          fontSize: height,
          lineHeight: 1,
          display: "inline-block",
        }}
      >
        <span style={{ color: "var(--wordmark-ink, var(--text-strong))" }}>MASH</span>
        <span style={{ color: "var(--brand-hover)" }}>FORGE</span>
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
