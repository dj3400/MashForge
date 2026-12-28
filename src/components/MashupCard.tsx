import { Link, useNavigate } from "react-router-dom";
import { Play, RadioTower, Sparkles, Star, Users } from "lucide-react";
import type { Mashup } from "../../shared/types";
import { classNames, formatNumber, timeAgo } from "../lib/format";
import { GamePair } from "./Brand";

export function MashupCard({
  mashup,
  variant = "grid",
  onPlay,
  showPlay = true,
}: {
  mashup: Mashup;
  variant?: "grid" | "row" | "mini";
  onPlay?: (mashup: Mashup) => void;
  showPlay?: boolean;
}) {
  const navigate = useNavigate();
  const isNew = Date.now() - new Date(mashup.updatedAt || mashup.publishedAt).getTime() < 1000 * 60 * 60 * 24 * 35;
  const mp = mashup.multiplayer;
  const play = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (onPlay) onPlay(mashup);
    else navigate(`/m/${mashup.slug}?play=1`);
  };
  const draft = mashup.status === "draft";

  return (
    <div className={classNames("mashup-card", `variant-${variant}`, draft && "is-draft")}>
      <Link to={`/m/${mashup.slug}`} className="mashup-card-main" aria-label={mashup.title}>
        <div className="mashup-art">
        <img src={mashup.cover} alt="" loading="lazy" draggable={false} />
        <div className="mashup-art-shade" />
        <div className="mashup-badges">
          {draft ? (
            <span className="pill pill-warn">Draft</span>
          ) : mp ? (
            <span className="pill pill-glass">
              <RadioTower size={12} /> MashForge Net · {mp.maxPlayers}
            </span>
          ) : isNew ? (
            <span className="pill pill-blue">New</span>
          ) : mashup.launchPick ? (
            <span className="pill pill-glass">Launch pick</span>
          ) : null}
        </div>
        <div className="mashup-rating">
          <Star size={12} fill="currentColor" />
          {(mashup.stars || 4).toFixed(1)}
        </div>
        <div className="mashup-art-bottom">
          <div className="mashup-art-title">{mashup.title}</div>
          <GamePair games={mashup.games} size={24} />
        </div>
        {showPlay && !draft && (
          <div className="mashup-hover">
            <button className="btn btn-primary btn-sm mashup-play-btn" onClick={play}>
              <Play size={14} fill="currentColor" /> Play
            </button>
            <span className="mashup-hover-meta">
              {mashup.games.map((g) => g.shortName || g.name).join(" + ")}
            </span>
          </div>
        )}
      </div>
      <div className="mashup-info">
        <div className="mashup-title-row">
          <div className="mashup-title">{mashup.title}</div>
          <span className="mashup-version">v{mashup.version}</span>
        </div>
        <div className="mashup-meta">
          <span className="truncate">{mashup.creator?.name || "MashForge creator"}</span>
          <span className="dot">·</span>
          <span className="truncate">{mashup.games.map((g) => g.shortName || g.name).join(" + ")}</span>
        </div>
          <div className="mashup-foot">
            <span className="mashup-installs">
              <Users size={12} /> {formatNumber(mashup.installs || 0)} plays
            </span>
            {mp && (
              <span className="mashup-mp">
                <RadioTower size={12} /> {mp.maxPlayers} players
              </span>
            )}
            {!mp && mashup.remixOf && (
              <span className="mashup-mp">
                <Sparkles size={12} /> Remix
              </span>
            )}
            <span className="mashup-updated">{timeAgo(mashup.updatedAt || mashup.publishedAt)}</span>
          </div>
        </div>
      </Link>
      {showPlay && !draft && (
        <div className="mashup-card-actions">
          <button type="button" className="btn btn-primary mashup-quick-play" onClick={play}>
            <Play size={14} fill="currentColor" /> Play now
          </button>
        </div>
      )}
    </div>
  );
}

export function MashupCardSkeleton() {
  return (
    <div className="mashup-card variant-grid">
      <div className="mashup-art skeleton" />
      <div className="mashup-info">
        <div className="skeleton" style={{ height: 16, width: "70%", borderRadius: 6 }} />
        <div className="skeleton" style={{ height: 12, width: "45%", borderRadius: 6 }} />
      </div>
    </div>
  );
}
