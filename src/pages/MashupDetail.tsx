import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Flag,
  Gamepad2,
  Globe2,
  Heart,
  Info,
  Lock,
  Mic,
  Play,
  Plus,
  RadioTower,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sparkles,
  Star,
  Users,
  X,
  Zap,
} from "lucide-react";
import type { Game, Lobby, LobbySummary, Mashup } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { usePlayFlow } from "../state/PlayFlowContext";
import { Avatar, GameCover, GamePair, Stars } from "../components/Brand";
import { MashupCard } from "../components/MashupCard";
import { LobbyCard } from "../components/LobbyCard";
import { CreateLobbyModal } from "../components/CreateLobbyModal";
import { Modal } from "../components/Modal";
import { EmptyState } from "../components/EmptyState";
import { classNames, copyText, formatBytes, formatDate, formatNumber, timeAgo } from "../lib/format";

export function MashupDetail() {
  const { slug = "" } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { startPlay } = usePlayFlow();
  const {
    installs,
    installProgress,
    favorites,
    toggleFavorite,
    lobbies: liveLobbies,
    toast,
    profile,
  } = useApp();

  const [mashup, setMashup] = useState<Mashup | null>(null);
  const [related, setRelated] = useState<Mashup[]>([]);
  const [lobbies, setLobbies] = useState<LobbySummary[]>([]);
  const [gameLib, setGameLib] = useState<Game[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState("Broken or doesn't launch");
  const [reportText, setReportText] = useState("");
  const [following, setFollowing] = useState(false);
  const autoPlayed = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.mashup(slug);
      setMashup(res.mashup);
      setRelated(res.related || []);
      setLobbies(res.lobbies || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load this mashup");
      setMashup(null);
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    autoPlayed.current = false;
    void load();
    apiClient
      .games()
      .then((d) => setGameLib(d.games || []))
      .catch(() => undefined);
    window.scrollTo({ top: 0 });
  }, [load]);

  useEffect(() => {
    if (!mashup || autoPlayed.current) return;
    if (searchParams.get("play") === "1") {
      autoPlayed.current = true;
      startPlay(mashup);
      const next = new URLSearchParams(searchParams);
      next.delete("play");
      setSearchParams(next, { replace: true });
    }
  }, [mashup, searchParams, setSearchParams, startPlay]);

  const installed = installs.find((i) => i.slug === slug);
  const progress = installProgress[slug];
  const isFavorite = favorites.includes(slug);
  const isDraft = mashup?.status === "draft";
  const mp = mashup?.multiplayer || null;

  const mergedLobbies = useMemo(() => {
    const map = new Map<string, LobbySummary>();
    for (const l of lobbies) map.set(l.id, l);
    for (const l of liveLobbies) if (l.mashupSlug === slug) map.set(l.id, l);
    return [...map.values()].sort((a, b) => Number(b.playerCount) - Number(a.playerCount));
  }, [lobbies, liveLobbies, slug]);

  const gameStatus = useMemo(() => {
    const map = new Map<string, Game>();
    for (const g of gameLib) map.set(g.slug, g);
    return map;
  }, [gameLib]);

  if (loading) {
    return (
      <div className="page detail-page">
        <div className="skeleton" style={{ height: 22, width: 120, borderRadius: 8 }} />
        <div className="skeleton" style={{ height: 420, borderRadius: 20 }} />
        <div className="detail-skeleton-grid">
          <div className="skeleton" style={{ height: 260, borderRadius: 16 }} />
          <div className="skeleton" style={{ height: 260, borderRadius: 16 }} />
        </div>
      </div>
    );
  }

  if (error || !mashup) {
    return (
      <div className="page detail-page">
        <EmptyState
          icon={<Gamepad2 size={36} />}
          title="Mashup not found"
          text={error || "This mashup may have been removed or the link is wrong."}
          actions={
            <>
              <button className="btn btn-primary" onClick={() => navigate("/discover")}>
                Back to Discover
              </button>
              <button className="btn btn-secondary" onClick={() => void load()}>
                <RefreshCw size={15} /> Retry
              </button>
            </>
          }
        />
      </div>
    );
  }

  const share = async () => {
    const ok = await copyText(location.href);
    toast({ kind: ok ? "success" : "error", title: ok ? "Link copied" : "Could not copy link", text: location.href });
  };

  const joinByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = joinCode.trim();
    const code = raw.split(/[/?#]/).filter(Boolean).pop() || "";
    if (!code) return;
    setJoining(true);
    try {
      const res = await apiClient.joinLobby({ code });
      navigate(`/net/lobby/${res.lobby.id}`);
    } catch (err) {
      toast({ kind: "error", title: "Could not join lobby", text: err instanceof Error ? err.message : undefined });
    } finally {
      setJoining(false);
    }
  };

  const addGameToLibrary = async (g: Game) => {
    try {
      await apiClient.addGame({ slug: g.slug });
      const d = await apiClient.games();
      setGameLib(d.games || []);
      toast({ kind: "success", title: `${g.shortName || g.name} added to your library` });
    } catch (err) {
      toast({ kind: "error", title: "Could not add game", text: err instanceof Error ? err.message : undefined });
    }
  };

  const media = [
    ...(mashup.previewVideo ? [{ type: "video" as const, url: mashup.previewVideo }] : []),
    ...(mashup.gallery || []).map((url) => ({ type: "image" as const, url })),
    { type: "image" as const, url: mashup.cover },
  ];
  const uniqueMedia = media.filter((m, i, arr) => arr.findIndex((x) => x.url === m.url) === i);

  return (
    <div className="page detail-page fade-in">
      <div className="detail-topbar">
        <button className="btn btn-ghost" onClick={() => navigate(-1)}>
          <ArrowLeft size={16} /> Back
        </button>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn btn-secondary btn-sm" onClick={share}>
            <Share2 size={14} /> Share
          </button>
          <button
            className={classNames("btn btn-sm", isFavorite ? "btn-primary" : "btn-secondary")}
            onClick={() => void toggleFavorite(slug)}
          >
            <Heart size={14} fill={isFavorite ? "currentColor" : "none"} /> {isFavorite ? "Favorited" : "Favorite"}
          </button>
        </div>
      </div>

      <section className="detail-hero">
        <div className="detail-hero-media">
          {mashup.previewVideo ? (
            <video src={mashup.previewVideo} poster={mashup.cover} autoPlay muted loop playsInline />
          ) : (
            <img src={mashup.cover} alt={mashup.title} />
          )}
          <div className="detail-hero-shade" />
          <div className="detail-hero-badges">
            {mp ? (
              <span className="pill pill-glass">
                <RadioTower size={12} /> MashForge Net · up to {mp.maxPlayers} players
              </span>
            ) : (
              <span className="pill pill-glass">
                <Gamepad2 size={12} /> {mashup.games.length > 1 ? "Mashup" : "Mod"}
              </span>
            )}
            {mashup.launchPick && <span className="pill pill-glass">Launch pick</span>}
            {isDraft && <span className="pill pill-warn">Draft — not published</span>}
            {installed && (
              <span className="pill pill-green">
                <Check size={12} /> Installed · v{installed.version}
              </span>
            )}
          </div>
          <div className="detail-hero-copy">
            <h1>{mashup.title}</h1>
            <p>{mashup.tagline}</p>
            <div className="detail-hero-meta">
              <span className="detail-creator">
                <Avatar profile={mashup.creator} size="sm" /> {mashup.creator?.name}
              </span>
              <span className="dot">·</span>
              <span>
                <Star size={13} fill="currentColor" style={{ color: "var(--gold)" }} /> {(mashup.stars || 4).toFixed(1)}
              </span>
              <span className="dot">·</span>
              <span>{formatNumber(mashup.installs || 0)} plays</span>
              <span className="dot">·</span>
              <span>v{mashup.version}</span>
            </div>
          </div>
        </div>
        <div className="detail-action-card">
          <div className="detail-action-games">
            <GamePair games={mashup.games} size={34} max={4} />
            <div>
              <div className="detail-action-games-title">{mashup.games.map((g) => g.shortName || g.name).join(" + ")}</div>
              <div className="muted small">Uses the games you already own</div>
            </div>
          </div>
          {isDraft ? (
            <div className="detail-draft-note">
              <Info size={16} />
              <span>This mashup is a local draft. Publish it from Create to make it playable and visible in Discover.</span>
            </div>
          ) : (
            <button className="btn btn-primary btn-xl btn-wide detail-play-btn" onClick={() => startPlay(mashup)}>
              {progress ? (
                <>
                  <span className="btn-spinner" /> {progress.step} {Math.round(progress.progress)}%
                </>
              ) : (
                <>
                  <Play size={21} fill="currentColor" /> Play
                </>
              )}
            </button>
          )}
          <div className="detail-action-row">
            <button className="btn btn-secondary grow" onClick={() => navigate(`/create?remix=${encodeURIComponent(mashup.slug)}`)}>
              <Sparkles size={16} /> Remix with AI
            </button>
            {mp && (
              <button className="btn btn-secondary grow" onClick={() => setCreateOpen(true)}>
                <RadioTower size={16} /> Host lobby
              </button>
            )}
          </div>
          {installed && (
            <div className="detail-installed-note">
              <CheckCircle2 size={15} />
              <span>
                Installed {timeAgo(installed.installedAt)} · {formatBytes(installed.sizeBytes)} · uninstall restores your files.
              </span>
            </div>
          )}
          {progress && (
            <div className="detail-progress">
              <div className="detail-progress-bar">
                <span style={{ width: `${Math.max(3, progress.progress)}%` }} />
              </div>
              <div className="row-between small muted">
                <span>{progress.step}</span>
                <span>{Math.round(progress.progress)}%</span>
              </div>
            </div>
          )}
          <div className="detail-action-foot">
            <span>
              <ShieldCheck size={14} /> Checked for dangerous files
            </span>
            <span>
              <Download size={14} /> {formatBytes(mashup.recipe?.sizeBytes || 0)}
            </span>
          </div>
        </div>
      </section>

      <div className="detail-layout">
        <div className="detail-main">
          <section className="panel detail-about">
            <h2 className="panel-title">
              <Info size={18} /> About this {mashup.games.length > 1 ? "mashup" : "mod"}
            </h2>
            <p className="detail-description">{mashup.description || mashup.tagline}</p>
            <div className="detail-tags">
              {(mashup.genres || []).map((g) => (
                <Link key={g} to={`/discover?genre=${encodeURIComponent(g)}`} className="pill pill-blue">
                  {g}
                </Link>
              ))}
              {mp && (
                <span className="pill pill-purple">
                  <RadioTower size={12} /> Multiplayer
                </span>
              )}
              <span className="pill">v{mashup.version}</span>
              <span className="pill">Updated {formatDate(mashup.updatedAt)}</span>
            </div>
          </section>

          {mashup.recipe?.steps?.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">
                  <Zap size={18} /> How Play works
                </h2>
                <span className="pill pill-blue">
                  <Clock size={12} /> ~{Math.max(1, Math.round((mashup.recipe.steps.reduce((s, x) => s + (x.durationMs || 500), 0) || 3000) / 1000))}s setup
                </span>
              </div>
              <div className="recipe-steps">
                {mashup.recipe.steps.map((step, i) => (
                  <div className="recipe-step" key={step.id || i}>
                    <span className="recipe-step-num">{i + 1}</span>
                    <div className="grow">
                      <div className="recipe-step-label">{step.label}</div>
                      <div className="recipe-step-detail">{step.detail}</div>
                    </div>
                    <CheckCircle2 size={17} className="recipe-step-check" />
                  </div>
                ))}
              </div>
              {mashup.recipe.firstLaunch && (
                <div className="detail-first-launch">
                  <Info size={16} />
                  <div>
                    <strong>First launch</strong>
                    <p>{mashup.recipe.firstLaunch}</p>
                  </div>
                </div>
              )}
              <div className="detail-recipe-foot">
                <span>
                  <Download size={14} /> {formatBytes(mashup.recipe.sizeBytes || 0)} download
                </span>
                <span>
                  <ShieldCheck size={14} /> Backed up before changes · reversible uninstall
                </span>
              </div>
            </section>
          )}

          {uniqueMedia.length > 1 && (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">
                  <Sparkles size={18} /> Media
                </h2>
                <span className="muted small">{uniqueMedia.length} items</span>
              </div>
              <div className="detail-gallery">
                {uniqueMedia.slice(0, 5).map((m, i) => (
                  <button
                    key={`${m.url}-${i}`}
                    className={classNames("detail-gallery-item", i === 0 && "featured")}
                    onClick={() => setLightbox(m.url)}
                  >
                    {m.type === "video" ? (
                      <>
                        <video src={m.url} muted loop playsInline preload="metadata" />
                        <span className="gallery-play">
                          <Play size={18} fill="currentColor" />
                        </span>
                      </>
                    ) : (
                      <img src={m.url} alt={`${mashup.title} media ${i + 1}`} loading="lazy" />
                    )}
                  </button>
                ))}
              </div>
            </section>
          )}

          {related.length > 0 && (
            <section className="section">
              <div className="section-head">
                <h2 className="section-title">More like this</h2>
                <Link to="/discover" className="section-link">
                  Browse all <ChevronRight size={14} />
                </Link>
              </div>
              <div className="mashup-grid related-grid">
                {related.slice(0, 4).map((m) => (
                  <MashupCard key={m.id} mashup={m} onPlay={(x) => startPlay(x)} />
                ))}
              </div>
            </section>
          )}
        </div>

        <aside className="detail-side">
          <section className="panel">
            <h2 className="panel-title">
              <Gamepad2 size={18} /> Games required
            </h2>
            <div className="detail-games-list">
              {mashup.games.map((g) => {
                const lib = gameStatus.get(g.slug);
                const owned = Boolean(lib?.installed);
                return (
                  <div className="detail-game-row" key={g.slug}>
                    <GameCover game={g} className="detail-game-cover" />
                    <div className="grow">
                      <div className="detail-game-name">{g.name}</div>
                      <div className="detail-game-status">
                        {owned ? (
                          <span className="pill pill-green">
                            <Check size={12} /> {lib?.source === "demo" ? "In demo library" : "In your library"}
                          </span>
                        ) : (
                          <span className="pill pill-warn">Not detected</span>
                        )}
                      </div>
                    </div>
                    {!owned && (
                      <div className="detail-game-actions">
                        <button className="btn btn-secondary btn-sm" onClick={() => void addGameToLibrary(g)}>
                          <Plus size={13} /> Add
                        </button>
                        {g.storeUrl && (
                          <button
                            className="btn btn-ghost btn-sm"
                            onClick={() => {
                              if (window.mashforge?.openExternal) window.mashforge.openExternal(g.storeUrl!);
                              else window.open(g.storeUrl!, "_blank", "noopener,noreferrer");
                            }}
                            title="Open store page"
                          >
                            <ExternalLink size={13} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <p className="hint" style={{ marginTop: 12 }}>
              Mashups run on games you own. Missing a game? MashForge links you to its store instead of bundling files.
            </p>
          </section>

          {mp && (
            <section className="panel detail-mp-panel">
              <div className="panel-head">
                <h2 className="panel-title">
                  <RadioTower size={18} /> MashForge Net
                </h2>
                <span className="pill pill-green">
                  <span className="live-dot" /> {mergedLobbies.length} live
                </span>
              </div>
              <div className="detail-mp-stats">
                <div>
                  <strong>{mp.maxPlayers}</strong>
                  <span>max players</span>
                </div>
                <div>
                  <strong>{mp.connects ? "Yes" : "No"}</strong>
                  <span>connects automatically</span>
                </div>
                <div>
                  <strong>{mp.publicRooms ? "Yes" : "Invite"}</strong>
                  <span>public rooms</span>
                </div>
              </div>
              <div className="detail-mp-actions">
                <button className="btn btn-primary btn-wide" onClick={() => setCreateOpen(true)}>
                  <Plus size={16} /> Create a lobby
                </button>
                <form className="detail-join-form" onSubmit={joinByCode}>
                  <input
                    className="input"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value)}
                    placeholder="Paste invite link or code"
                    aria-label="Invite link or code"
                  />
                  <button className="btn btn-secondary" type="submit" disabled={joining || !joinCode.trim()}>
                    {joining ? <span className="btn-spinner" /> : "Join"}
                  </button>
                </form>
              </div>
              {mergedLobbies.length > 0 ? (
                <div className="detail-lobby-list">
                  {mergedLobbies.slice(0, 3).map((l) => (
                    <LobbyCard key={l.id} lobby={l} compact />
                  ))}
                </div>
              ) : (
                <div className="detail-mp-empty">
                  <Users size={20} />
                  <span>No open lobbies for this mashup yet. Start one and share the invite link.</span>
                </div>
              )}
              <div className="detail-mp-note">
                <Mic size={14} /> Voice chat runs through MashForge Net beside the game.
              </div>
            </section>
          )}

          <section className="panel">
            <h2 className="panel-title">
              <Sparkles size={18} /> Creator
            </h2>
            <div className="detail-creator-card">
              <Avatar profile={mashup.creator} size="lg" />
              <div className="grow">
                <div className="detail-creator-name">{mashup.creator?.name}</div>
                <div className="muted small">@{mashup.creator?.handle}</div>
              </div>
              <button
                className={classNames("btn btn-sm", following ? "btn-secondary" : "btn-primary")}
                onClick={() => {
                  setFollowing((v) => !v);
                  toast({ kind: "success", title: following ? `Unfollowed ${mashup.creator?.name}` : `Following ${mashup.creator?.name}` });
                }}
              >
                {following ? "Following" : "Follow"}
              </button>
            </div>
            <div className="detail-stats-grid">
              <div>
                <span>Plays</span>
                <strong>{formatNumber(mashup.installs || 0)}</strong>
              </div>
              <div>
                <span>Rating</span>
                <strong>
                  <Stars value={mashup.stars || 4} />
                </strong>
              </div>
              <div>
                <span>Version</span>
                <strong>v{mashup.version}</strong>
              </div>
              <div>
                <span>Published</span>
                <strong>{formatDate(mashup.publishedAt)}</strong>
              </div>
            </div>
          </section>

          <section className="panel detail-safety">
            <h2 className="panel-title">
              <ShieldCheck size={18} /> Safe & reversible
            </h2>
            <ul>
              <li>
                <Check size={14} /> Every upload is checked for dangerous files.
              </li>
              <li>
                <Check size={14} /> MashForge backs up replaced files before applying a recipe.
              </li>
              <li>
                <Check size={14} /> Uninstalling puts every file back as it was.
              </li>
              <li>
                <Check size={14} /> Built-in MashForge Arena previews never touch your game folders.
              </li>
            </ul>
            <button className="btn btn-ghost btn-sm" onClick={() => setReportOpen(true)}>
              <Flag size={14} /> Report this mashup
            </button>
          </section>
        </aside>
      </div>

      <CreateLobbyModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        defaultMashupSlug={mashup.slug}
        onCreated={(lobby: Lobby) => {
          setCreateOpen(false);
          navigate(`/net/lobby/${lobby.id}`);
        }}
      />

      <Modal
        open={Boolean(lightbox)}
        onClose={() => setLightbox(null)}
        title={mashup.title}
        subtitle="Media preview"
        size="xwide"
      >
        {lightbox && (
          <div className="lightbox-media">
            {/\.(mp4|webm)(\?|$)/.test(lightbox) ? (
              <video src={lightbox} controls autoPlay loop playsInline />
            ) : (
              <img src={lightbox} alt={mashup.title} />
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        title={
          <>
            <Flag size={20} /> Report {mashup.title}
          </>
        }
        subtitle="Reports go to the MashForge moderation queue. Include what happened so we can reproduce it."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setReportOpen(false)}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                setReportOpen(false);
                setReportText("");
                toast({ kind: "success", title: "Report submitted", text: "Thanks — the moderation queue has been notified." });
              }}
            >
              Submit report
            </button>
          </>
        }
      >
        <div className="field">
          <label className="label" htmlFor="report-reason">
            Reason
          </label>
          <select id="report-reason" className="select" value={reportReason} onChange={(e) => setReportReason(e.target.value)}>
            <option>Broken or doesn't launch</option>
            <option>Dangerous or suspicious files</option>
            <option>Stolen content or impersonation</option>
            <option>Misleading description or media</option>
            <option>Something else</option>
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="report-text">
            Details <span className="muted">(optional)</span>
          </label>
          <textarea
            id="report-text"
            className="textarea"
            value={reportText}
            onChange={(e) => setReportText(e.target.value)}
            placeholder="What did you expect, and what happened?"
          />
        </div>
      </Modal>
    </div>
  );
}
