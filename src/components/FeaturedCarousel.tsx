import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronLeft, ChevronRight, Play, RadioTower, Sparkles, Star } from "lucide-react";
import type { Mashup } from "../../shared/types";
import { classNames, formatNumber } from "../lib/format";
import { useApp } from "../state/AppContext";
import { GamePair } from "./Brand";

export function FeaturedCarousel({
  items,
  onPlay,
}: {
  items: Mashup[];
  onPlay: (mashup: Mashup) => void;
}) {
  const navigate = useNavigate();
  const { settings } = useApp();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = items.length;
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (index >= count) setIndex(0);
  }, [count, index]);

  const go = useCallback(
    (dir: number) => {
      if (count < 2) return;
      setIndex((i) => (i + dir + count) % count);
    },
    [count],
  );

  useEffect(() => {
    if (paused || count < 2 || settings.reduceMotion) return;
    timer.current = window.setInterval(() => go(1), 6500);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [go, paused, count, settings.reduceMotion]);

  const safeIndex = count > 0 ? index % count : 0;

  const slides = useMemo(() => {
    if (!count) return [];
    const out: { item: Mashup; offset: number; i: number }[] = [];
    for (let offset = -1; offset <= 1; offset++) {
      const i = (safeIndex + offset + count) % count;
      if (count === 2 && offset !== 0) {
        const other = (safeIndex + 1) % count;
        if (offset === -1) out.push({ item: items[other], offset, i: other });
        continue;
      }
      out.push({ item: items[i], offset, i });
    }
    return out;
  }, [count, safeIndex, items]);

  if (!count) return null;
  const current = items[safeIndex];

  return (
    <section
      className="featured-wrap"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      aria-label="Featured mashups"
    >
      <div className={classNames("featured", count === 1 && "single")}>
        {slides.map(({ item, offset, i }) => {
          const active = offset === 0;
          const mp = item.multiplayer;
          return (
            <article
              key={`${item.id}-${offset}`}
              className={classNames("featured-slide", active && "shown")}
              style={{ ["--offset" as string]: offset }}
              onClick={() => {
                if (!active) setIndex(i);
              }}
              aria-hidden={!active}
            >
              <img className="featured-img" src={item.cover} alt="" draggable={false} />
              <div className="featured-shade" />
              {active && (
                <div className="featured-copy">
                  <div className="featured-badges">
                    {mp ? (
                      <span className="pill pill-glass">
                        <RadioTower size={12} /> MashForge Net · up to {mp.maxPlayers} players
                      </span>
                    ) : (
                      <span className="pill pill-glass">
                        <Sparkles size={12} /> {item.games.length > 1 ? "Mashup" : "Mod"}
                      </span>
                    )}
                    <span className="pill pill-glass">
                      <Star size={12} fill="currentColor" style={{ color: "var(--gold)" }} /> {(item.stars || 4).toFixed(1)}
                    </span>
                    <span className="pill pill-glass">{formatNumber(item.installs || 0)} plays</span>
                  </div>
                  <h2 className="featured-title">{item.title}</h2>
                  <p className="featured-tagline">{item.tagline}</p>
                  <div className="featured-games">
                    <GamePair games={item.games} size={26} />
                    <span>{item.games.map((g) => g.shortName || g.name).join(" + ")}</span>
                    <span className="dot">·</span>
                    <span className="muted">by {item.creator?.name}</span>
                  </div>
                  <div className="featured-actions">
                    <button
                      className="btn btn-primary btn-lg"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onPlay(item);
                      }}
                    >
                      <Play size={18} fill="currentColor" /> Play
                    </button>
                    <button
                      className="btn btn-secondary btn-lg"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        navigate(`/create?remix=${encodeURIComponent(item.slug)}`);
                      }}
                    >
                      <Sparkles size={17} /> Remix with AI
                    </button>
                    <button
                      className="btn btn-ghost btn-lg featured-more"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        navigate(`/m/${item.slug}`);
                      }}
                    >
                      View details
                    </button>
                  </div>
                </div>
              )}
            </article>
          );
        })}
        {count > 1 && (
          <>
            <button className="featured-arrow left" onClick={() => go(-1)} aria-label="Previous featured mashup">
              <ChevronLeft size={22} />
            </button>
            <button className="featured-arrow right" onClick={() => go(1)} aria-label="Next featured mashup">
              <ChevronRight size={22} />
            </button>
          </>
        )}
      </div>
      {count > 1 && (
        <div className="featured-dots" role="tablist" aria-label="Featured slides">
          {items.map((item, i) => (
            <button
              key={item.id}
              className={classNames("featured-dot", i === index && "active")}
              onClick={() => setIndex(i)}
              aria-label={`Show ${item.title}`}
              aria-selected={i === index}
              role="tab"
            />
          ))}
        </div>
      )}
      <div className="sr-only" aria-live="polite">
        {current.title}
      </div>
    </section>
  );
}
