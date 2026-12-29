import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  Compass,
  Gamepad2,
  LoaderCircle,
  Play,
  Plus,
  RadioTower,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import type { Game, HomeData, Mashup } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { usePlayFlow } from "../state/PlayFlowContext";
import { FeaturedCarousel } from "../components/FeaturedCarousel";
import { MashupCard, MashupCardSkeleton } from "../components/MashupCard";
import { Row } from "../components/Row";
import { LobbyCard } from "../components/LobbyCard";
import { EmptyState } from "../components/EmptyState";
import { classNames, formatNumber } from "../lib/format";

type Sort = "popular" | "new" | "rating" | "az";

const SORTS: { id: Sort; label: string }[] = [
  { id: "popular", label: "Most played" },
  { id: "new", label: "Newest" },
  { id: "rating", label: "Top rated" },
  { id: "az", label: "A–Z" },
];

export function Discover() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { startPlay } = usePlayFlow();
  const { lobbies, onlineCount, wsStatus, toast } = useApp();
  const q = params.get("q") || "";
  const game = params.get("game") || "";
  const sort = (params.get("sort") as Sort) || "popular";
  const multiplayerOnly = params.get("multiplayer") === "1";
  const genre = params.get("genre") || "";

  const [home, setHome] = useState<HomeData | null>(null);
  const [homeLoading, setHomeLoading] = useState(true);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [items, setItems] = useState<Mashup[]>([]);
  const [total, setTotal] = useState(0);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [searchInput, setSearchInput] = useState(q);
  const [visible, setVisible] = useState(24);
  const [games, setGames] = useState<Game[]>([]);
  const browseRef = useRef<HTMLDivElement>(null);
  const reqRef = useRef(0);

  const updateParams = useCallback(
    (patch: Record<string, string | null>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null || v === "") next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const loadHome = useCallback(async () => {
    setHomeLoading(true);
    setHomeError(null);
    try {
      const data = await apiClient.home();
      setHome(data);
    } catch (err) {
      setHomeError(err instanceof Error ? err.message : "Could not load Discover");
    } finally {
      setHomeLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHome();
    apiClient
      .games()
      .then((d) => setGames(d.games || []))
      .catch(() => undefined);
  }, [loadHome]);

  useEffect(() => {
    setSearchInput(q);
  }, [q]);

  useEffect(() => {
    if (searchInput === q) return;
    const t = window.setTimeout(() => {
      if (window.location.pathname !== "/discover") return;
      updateParams({ q: searchInput || null });
    }, 280);
    return () => window.clearTimeout(t);
  }, [q, searchInput, updateParams]);

  useEffect(() => {
    const req = ++reqRef.current;
    setCatalogLoading(true);
    setCatalogError(null);
    setVisible(24);
    apiClient
      .catalog({ search: q, game, sort, multiplayer: multiplayerOnly, genre, limit: 100 })
      .then((res) => {
        if (req !== reqRef.current) return;
        setItems(res.items || []);
        setTotal(res.total ?? (res.items || []).length);
      })
      .catch((err) => {
        if (req !== reqRef.current) return;
        setCatalogError(err instanceof Error ? err.message : "Could not load mashups");
      })
      .finally(() => {
        if (req === reqRef.current) setCatalogLoading(false);
      });
  }, [q, game, sort, multiplayerOnly, genre, retryKey]);

  const featured = useMemo(() => {
    if (home?.featured?.length) return home.featured;
    return items.slice(0, 5);
  }, [home, items]);

  const picks = home?.picks?.length ? home.picks : items.slice(0, 12);
  const newItems = home?.new?.length ? home.new : [...items].sort((a, b) => +new Date(b.publishedAt) - +new Date(a.publishedAt)).slice(0, 12);
  const multiplayerItems = home?.multiplayer?.length ? home.multiplayer : items.filter((m) => m.multiplayer).slice(0, 12);
  const topGames = (home?.games || []).slice(0, 14);
  const activeGame = games.find((g) => g.slug === game) || topGames.find((x) => x.game.slug === game)?.game;
  const hasFilters = Boolean(q || game || multiplayerOnly || genre || sort !== "popular");
  const shown = items.slice(0, visible);
  const catalogEmpty = !catalogLoading && !catalogError && !hasFilters && total === 0 && (home?.stats?.mashups ?? 0) === 0;

  const clearFilters = () => {
    setSearchInput("");
    setParams(new URLSearchParams(), { replace: true });
  };

  const pickGame = (slug: string) => {
    updateParams({ game: game === slug ? null : slug });
    window.setTimeout(() => browseRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  };

  const liveLobbies = lobbies.slice(0, 2);

  const quickPlay = () => {
    const pool = items.filter((m) => m.status !== "draft");
    const fallback = [...(home?.featured || []), ...(home?.picks || []), ...(home?.new || []), ...(home?.multiplayer || [])];
    const pick = pool.length
      ? pool[Math.floor(Math.random() * pool.length)]
      : fallback[Math.floor(Math.random() * fallback.length)];
    if (pick) {
      startPlay(pick);
      return;
    }
    toast({ kind: "info", title: "No mashups yet", text: "Create your first mashup to start playing." });
    navigate("/create");
  };

  return (
    <div className="page discover-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">
            Discover
            <span className="pill pill-blue" style={{ fontSize: 12, height: 26 }}>
              <Sparkles size={13} /> {home?.stats?.mashups ?? total ?? "—"} mashups
            </span>
          </h1>
          <p className="page-sub">
            Play verified mashups and mods for the games you already own. Press Play and MashForge handles the setup.
          </p>
        </div>
        <div className="page-actions">
          {catalogEmpty ? (
            <button className="btn btn-primary" onClick={() => navigate("/create")}>
              <Plus size={17} /> Create your first mashup
            </button>
          ) : (
            <button className="btn btn-primary" onClick={quickPlay}>
              <Play size={16} fill="currentColor" /> Quick Play
            </button>
          )}
          <button className="btn btn-secondary" onClick={() => navigate("/net")}>
            <RadioTower size={16} /> MashForge Net
            <span className="pill pill-green" style={{ height: 20, padding: "0 7px" }}>
              {lobbies.length} live
            </span>
          </button>
          <button className="btn btn-secondary" onClick={() => navigate("/create")}>
            <Plus size={17} /> Create with AI
          </button>
        </div>
      </div>

      <div className="discover-start">
        <div className="discover-start-copy">
          <strong>{catalogEmpty ? "Start with your games" : "New to MashForge?"}</strong>
          <span>
            {catalogEmpty
              ? "Add a game, then create your first mashup with AI. Nothing is preloaded from another service."
              : "Pick a mashup below and press Play. MashForge handles the setup — no files to manage."}
          </span>
        </div>
        <div className="discover-start-steps">
          {catalogEmpty ? (
            <>
              <span><b>1</b> Add games</span>
              <span><b>2</b> Create a mashup</span>
              <span><b>3</b> Play with friends</span>
            </>
          ) : (
            <>
              <span><b>1</b> Pick a mashup</span>
              <span><b>2</b> Press Play</span>
              <span><b>3</b> Invite friends</span>
            </>
          )}
        </div>
      </div>

      {homeError && !home && (
        <div className="inline-error">
          <span>Could not load the featured catalog: {homeError}</span>
          <button className="btn btn-secondary btn-sm" onClick={() => void loadHome()}>
            <RefreshCw size={14} /> Retry
          </button>
        </div>
      )}

      {homeLoading && !home ? (
        <div className="featured-skeleton skeleton" />
      ) : (
        <FeaturedCarousel items={featured} onPlay={(m) => startPlay(m)} />
      )}

      {topGames.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">
              Browse by game
              <span className="count">{home?.games?.length || topGames.length} games</span>
            </h2>
            {game && (
              <button className="section-link" onClick={() => updateParams({ game: null })}>
                Clear game filter <X size={13} />
              </button>
            )}
          </div>
          <Row ariaLabel="Browse mashups by game">
            {topGames.map(({ game: g, count }) => (
              <button
                key={g.slug}
                className={classNames("game-browse-card", game === g.slug && "active")}
                onClick={() => pickGame(g.slug)}
                title={`${g.name} — ${count} mashups`}
              >
                <span className="game-browse-art">
                  <img src={g.cover} alt="" loading="lazy" draggable={false} />
                  <span className="game-browse-count">{count} mashups</span>
                  {game === g.slug && (
                    <span className="game-browse-check">
                      <X size={13} />
                    </span>
                  )}
                </span>
                <span className="game-browse-name">{g.shortName || g.name}</span>
              </button>
            ))}
          </Row>
        </section>
      )}

      {picks.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">
              Our picks
              <span className="count">Hand-checked by MashForge</span>
            </h2>
            <button className="section-link" onClick={() => updateParams({ sort: "rating" })}>
              See top rated <ArrowRight size={14} />
            </button>
          </div>
          <Row ariaLabel="Our picks">
            {picks.slice(0, 12).map((m) => (
              <div key={m.id} className="row-item">
                <MashupCard mashup={m} variant="row" onPlay={(x) => startPlay(x)} />
              </div>
            ))}
          </Row>
        </section>
      )}

      <section className="net-banner-section">
        <div className="net-banner">
          <div className="net-banner-glow" />
          <div className="net-banner-copy">
            <div className="net-banner-eyebrow">
              <span className="live-dot" /> MashForge Net · Multiplayer out of the box
            </div>
            <h2>
              Up to 256 players.
              <br />
              One shared lobby.
            </h2>
            <p>
              Multiplayer mashups come with an invite link. Keep it private, send it to friends, or open a public lobby. No port
              forwarding, no setup.
            </p>
            <div className="net-banner-stats">
              <div>
                <strong>{onlineCount || lobbies.reduce((s, l) => s + l.playerCount, 0) || 0}</strong>
                <span>online now</span>
              </div>
              <div>
                <strong>{lobbies.length}</strong>
                <span>public lobbies</span>
              </div>
              <div>
                <strong>256</strong>
                <span>max players</span>
              </div>
            </div>
            <div className="net-banner-actions">
              <button className="btn btn-primary" onClick={() => navigate("/net")}>
                <RadioTower size={16} /> Open MashForge Net
              </button>
              <button className="btn btn-secondary" onClick={() => navigate("/net?create=1")}>
                <Plus size={16} /> Create a lobby
              </button>
            </div>
          </div>
          <div className="net-banner-side">
            <div className="net-banner-side-head">
              <span>Live public lobbies</span>
              <span className={classNames("pill", wsStatus === "open" ? "pill-green" : "pill-warn")}>
                <span className="live-dot" style={{ background: wsStatus === "open" ? undefined : "var(--warn)" }} />
                {wsStatus === "open" ? "Live" : "Reconnecting"}
              </span>
            </div>
            {liveLobbies.length > 0 ? (
              liveLobbies.map((l) => <LobbyCard key={l.id} lobby={l} compact />)
            ) : (
              <div className="net-banner-empty">
                <Users size={22} />
                <span>No public lobbies right now. Be the first to open one.</span>
              </div>
            )}
          </div>
        </div>
      </section>

      {multiplayerItems.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">
              <RadioTower size={19} style={{ color: "var(--brand)" }} /> Multiplayer on MashForge Net
              <span className="count">Invite links included</span>
            </h2>
            <button className="section-link" onClick={() => updateParams({ multiplayer: "1" })}>
              See all multiplayer <ArrowRight size={14} />
            </button>
          </div>
          <Row ariaLabel="Multiplayer mashups">
            {multiplayerItems.slice(0, 12).map((m) => (
              <div key={m.id} className="row-item">
                <MashupCard mashup={m} variant="row" onPlay={(x) => startPlay(x)} />
              </div>
            ))}
          </Row>
        </section>
      )}

      {newItems.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">
              New this week
              <span className="count">Fresh from creators</span>
            </h2>
            <button className="section-link" onClick={() => updateParams({ sort: "new" })}>
              See newest <ArrowRight size={14} />
            </button>
          </div>
          <Row ariaLabel="New mashups">
            {newItems.slice(0, 12).map((m) => (
              <div key={m.id} className="row-item">
                <MashupCard mashup={m} variant="row" onPlay={(x) => startPlay(x)} />
              </div>
            ))}
          </Row>
        </section>
      )}

      <section className="section browse-section" ref={browseRef} id="browse">
        <div className="section-head browse-head">
          <div>
            <h2 className="section-title">
              Browse all mashups
              <span className="count">{catalogLoading ? "…" : `${total} results`}</span>
            </h2>
            <p className="page-sub" style={{ marginTop: 4 }}>
              {activeGame
                ? `Showing mashups for ${activeGame.name}`
                : catalogEmpty
                  ? "Your local catalog is empty. Create a mashup to get started."
                  : "Every mashup and mod in the catalog."}
            </p>
          </div>
          <div className="browse-controls">
            <div className="input-wrap browse-search">
              <Search size={16} />
              <input
                className="input"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search mashups, games, creators…"
                aria-label="Search mashups"
              />
              {searchInput && (
                <button className="input-clear" onClick={() => setSearchInput("")} aria-label="Clear search">
                  <X size={14} />
                </button>
              )}
            </div>
            <div className="select-wrap">
              <SlidersHorizontal size={15} />
              <select className="select" value={sort} onChange={(e) => updateParams({ sort: e.target.value === "popular" ? null : e.target.value })} aria-label="Sort mashups">
                {SORTS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
            <button
              className={classNames("chip", multiplayerOnly && "active")}
              onClick={() => updateParams({ multiplayer: multiplayerOnly ? null : "1" })}
            >
              <RadioTower size={14} /> Multiplayer only
            </button>
          </div>
        </div>

        {hasFilters && (
          <div className="active-filters">
            {q && (
              <button className="filter-pill" onClick={() => updateParams({ q: null })}>
                Search: “{q}” <X size={12} />
              </button>
            )}
            {game && (
              <button className="filter-pill" onClick={() => updateParams({ game: null })}>
                Game: {activeGame?.shortName || game} <X size={12} />
              </button>
            )}
            {multiplayerOnly && (
              <button className="filter-pill" onClick={() => updateParams({ multiplayer: null })}>
                Multiplayer only <X size={12} />
              </button>
            )}
            {genre && (
              <button className="filter-pill" onClick={() => updateParams({ genre: null })}>
                Genre: {genre} <X size={12} />
              </button>
            )}
            <button className="filter-clear" onClick={clearFilters}>
              Clear all
            </button>
          </div>
        )}

        {catalogError ? (
          <div className="inline-error">
            <span>{catalogError}</span>
            <button className="btn btn-secondary btn-sm" onClick={() => setRetryKey((k) => k + 1)}>
              <RefreshCw size={14} /> Retry
            </button>
          </div>
        ) : catalogLoading && items.length === 0 ? (
          <div className="mashup-grid">
            {Array.from({ length: 12 }).map((_, i) => (
              <MashupCardSkeleton key={i} />
            ))}
          </div>
        ) : shown.length === 0 ? (
          catalogEmpty ? (
            <EmptyState
              icon={<Sparkles size={36} />}
              title="No mashups yet"
              text="MashForge starts clean. Create your first mashup from the games on this PC, or add a game to get started."
              actions={
                <>
                  <button className="btn btn-primary" onClick={() => navigate("/create")}>
                    <Plus size={17} /> Create your first mashup
                  </button>
                  <button className="btn btn-secondary" onClick={() => navigate("/games")}>
                    <Gamepad2 size={16} /> Open My Games
                  </button>
                </>
              }
            />
          ) : (
            <EmptyState
              icon={<Compass size={36} />}
              title="No mashups match those filters"
              text="Try a different game, clear the search, or turn off the multiplayer filter."
              actions={
                <button className="btn btn-primary" onClick={clearFilters}>
                  Clear filters
                </button>
              }
            />
          )
        ) : (
          <>
            <div className="mashup-grid">
              {shown.map((m) => (
                <MashupCard key={m.id} mashup={m} onPlay={(x) => startPlay(x)} />
              ))}
            </div>
            {visible < items.length && (
              <div className="load-more-row">
                <button className="btn btn-secondary" onClick={() => setVisible((v) => v + 24)}>
                  <LoaderCircle size={15} /> Show more ({items.length - visible} remaining)
                </button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="discover-footer-cta">
        <div className="discover-footer-card">
          <div className="discover-footer-icon">
            <Sparkles size={22} />
          </div>
          <div className="grow">
            <h3>Have an idea for a mashup?</h3>
            <p>Pick two games you own, send MashForge's instructions to your coding agent, and publish it to Discover.</p>
          </div>
          <button className="btn btn-primary" onClick={() => navigate("/create")}>
            <Gamepad2 size={16} /> Start creating
          </button>
        </div>
      </section>
    </div>
  );
}
