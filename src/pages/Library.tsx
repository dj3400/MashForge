import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Download,
  FolderOpen,
  HardDrive,
  Heart,
  LibraryBig,
  Play,
  RefreshCw,
  Trash2,
  UploadCloud,
} from "lucide-react";
import type { InstallRecord, Mashup } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { usePlayFlow } from "../state/PlayFlowContext";
import { MashupCard, MashupCardSkeleton } from "../components/MashupCard";
import { EmptyState } from "../components/EmptyState";
import { Modal } from "../components/Modal";
import { classNames, formatBytes, timeAgo } from "../lib/format";

type Tab = "installed" | "favorites" | "recent";

export function Library() {
  const navigate = useNavigate();
  const { startPlay } = usePlayFlow();
  const {
    installs,
    installProgress,
    favorites,
    recent,
    refreshLibrary,
    uninstallMashup,
    updateMashup,
    toast,
  } = useApp();
  const [tab, setTab] = useState<Tab>("installed");
  const [catalog, setCatalog] = useState<Mashup[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmUninstall, setConfirmUninstall] = useState<InstallRecord | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      await refreshLibrary();
      const res = await apiClient.catalog({ limit: 200 });
      setCatalog(res.items || []);
    } catch (err) {
      toast({ kind: "error", title: "Could not load your library", text: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [refreshLibrary, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const bySlug = useMemo(() => new Map(catalog.map((m) => [m.slug, m])), [catalog]);
  const installedRows = useMemo(
    () =>
      installs
        .map((install) => ({ install, mashup: bySlug.get(install.slug) }))
        .filter((x): x is { install: InstallRecord; mashup: Mashup } => Boolean(x.mashup))
        .sort((a, b) => +new Date(b.install.updatedAt) - +new Date(a.install.updatedAt)),
    [bySlug, installs],
  );
  const favoriteRows = useMemo(
    () => favorites.map((slug) => bySlug.get(slug)).filter((m): m is Mashup => Boolean(m)),
    [bySlug, favorites],
  );
  const recentRows = useMemo(
    () =>
      recent
        .map((r) => ({ ...r, mashup: bySlug.get(r.slug) }))
        .filter((x): x is { slug: string; playedAt: string; mashup: Mashup } => Boolean(x.mashup)),
    [bySlug, recent],
  );
  const activeDownloads = Object.values(installProgress).filter((p) => p.status === "installing");
  const totalBytes = installs.reduce((sum, i) => sum + (i.sizeBytes || 0), 0);
  const updates = installedRows.filter(({ install, mashup }) => install.status === "update_available" || install.version !== mashup.version);

  const tabs: { id: Tab; label: string; count: number; icon: typeof LibraryBig }[] = [
    { id: "installed", label: "Installed", count: installedRows.length, icon: LibraryBig },
    { id: "favorites", label: "Favorites", count: favoriteRows.length, icon: Heart },
    { id: "recent", label: "Recent", count: recentRows.length, icon: Clock },
  ];

  return (
    <div className="page library-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">Library</h1>
          <p className="page-sub">Your mashups, downloads, and play history — all in one place. Uninstalling restores your game files.</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-secondary" onClick={() => void load()}>
            <RefreshCw size={15} /> Refresh
          </button>
          <button className="btn btn-secondary" onClick={() => navigate("/games")}>
            <LibraryBig size={16} /> Game Library
          </button>
          <button className="btn btn-primary" onClick={() => navigate("/discover")}>
            <LibraryBig size={16} /> Browse mashups
          </button>
        </div>
      </div>

      <div className="library-stats">
        <div className="library-stat">
          <span className="library-stat-icon blue">
            <Download size={18} />
          </span>
          <div>
            <strong>{installs.length}</strong>
            <span>installed mashups</span>
          </div>
        </div>
        <div className="library-stat">
          <span className="library-stat-icon purple">
            <HardDrive size={18} />
          </span>
          <div>
            <strong>{formatBytes(totalBytes)}</strong>
            <span>used by recipes & files</span>
          </div>
        </div>
        <div className="library-stat">
          <span className="library-stat-icon green">
            <CheckCircle2 size={18} />
          </span>
          <div>
            <strong>{updates.length}</strong>
            <span>updates available</span>
          </div>
        </div>
        <div className="library-stat">
          <span className="library-stat-icon gold">
            <Heart size={18} />
          </span>
          <div>
            <strong>{favorites.length}</strong>
            <span>favorites saved</span>
          </div>
        </div>
      </div>

      {activeDownloads.length > 0 && (
        <section className="panel downloads-panel">
          <div className="panel-head">
            <h2 className="panel-title">
              <Download size={18} /> Downloads
            </h2>
            <span className="pill pill-blue">{activeDownloads.length} active</span>
          </div>
          <div className="downloads-list">
            {activeDownloads.map((p) => {
              const m = bySlug.get(p.slug);
              return (
                <div className="download-row" key={p.slug}>
                  <img src={m?.cover || "/media/covers/skycraft.jpg"} alt="" />
                  <div className="grow">
                    <div className="row-between">
                      <strong>{m?.title || p.slug}</strong>
                      <span className="muted small">{Math.round(p.progress)}%</span>
                    </div>
                    <div className="detail-progress-bar" style={{ marginTop: 7 }}>
                      <span style={{ width: `${Math.max(3, p.progress)}%` }} />
                    </div>
                    <div className="muted small" style={{ marginTop: 5 }}>
                      {p.step}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="tabs">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.id} className={classNames("tab", tab === t.id && "active")} onClick={() => setTab(t.id)}>
              <Icon size={17} /> {t.label} <span className="tab-count">{t.count}</span>
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="mashup-grid">
          {Array.from({ length: 6 }).map((_, i) => (
            <MashupCardSkeleton key={i} />
          ))}
        </div>
      ) : tab === "installed" ? (
        installedRows.length === 0 ? (
          <EmptyState
            icon={<LibraryBig size={36} />}
            title="Your mashups live here"
            text="Press Play on any mashup in Discover and MashForge installs what it needs, sets everything up, and keeps it ready in your Library."
            actions={
              <>
                <button className="btn btn-primary btn-lg" onClick={() => navigate("/discover")}>
                  Browse mashups <ArrowRight size={17} />
                </button>
                <button className="btn btn-secondary btn-lg" onClick={() => navigate("/create")}>
                  <UploadCloud size={17} /> Create your own
                </button>
              </>
            }
          />
        ) : (
          <div className="library-grid">
            {installedRows.map(({ install, mashup }) => {
              const hasUpdate = install.status === "update_available" || install.version !== mashup.version;
              const busy = installProgress[mashup.slug]?.status === "installing";
              return (
                <div className="library-item" key={mashup.slug}>
                  <MashupCard mashup={mashup} onPlay={(m) => startPlay(m)} />
                  <div className="library-item-actions">
                    <button className="btn btn-primary btn-sm grow" onClick={() => startPlay(mashup)} disabled={busy}>
                      {busy ? <span className="btn-spinner" /> : <Play size={14} fill="currentColor" />}
                      {busy ? "Setting up…" : "Play"}
                    </button>
                    {hasUpdate ? (
                      <button className="btn btn-secondary btn-sm" onClick={() => void updateMashup(mashup.slug)} disabled={busy}>
                        <RefreshCw size={14} /> Update
                      </button>
                    ) : (
                      <span className="pill pill-green library-installed-pill">
                        <CheckCircle2 size={12} /> v{install.version}
                      </span>
                    )}
                    <button
                      className="btn btn-ghost btn-sm btn-icon"
                      onClick={() => setConfirmUninstall(install)}
                      title="Uninstall and restore files"
                      aria-label={`Uninstall ${mashup.title}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                  <div className="library-item-meta">
                    <span>
                      <FolderOpen size={13} /> {formatBytes(install.sizeBytes)} · {install.manifest?.length || 0} files
                    </span>
                    <span>Installed {timeAgo(install.installedAt)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : tab === "favorites" ? (
        favoriteRows.length === 0 ? (
          <EmptyState
            icon={<Heart size={36} />}
            title="No favorites yet"
            text="Tap the heart on any mashup page to keep it here for later."
            actions={
              <button className="btn btn-primary" onClick={() => navigate("/discover")}>
                Find something to play
              </button>
            }
          />
        ) : (
          <div className="mashup-grid">
            {favoriteRows.map((m) => (
              <MashupCard key={m.id} mashup={m} onPlay={(x) => startPlay(x)} />
            ))}
          </div>
        )
      ) : recentRows.length === 0 ? (
        <EmptyState
          icon={<Clock size={36} />}
          title="Nothing played yet"
          text="Once you launch a mashup, it shows up here so you can jump back in with one click."
          actions={
            <button className="btn btn-primary" onClick={() => navigate("/discover")}>
              Discover mashups
            </button>
          }
        />
      ) : (
        <div className="recent-list">
          {recentRows.map(({ mashup, playedAt }) => (
            <div className="recent-row" key={mashup.slug}>
              <img src={mashup.cover} alt="" className="recent-cover" />
              <div className="grow">
                <div className="recent-title">{mashup.title}</div>
                <div className="muted small">
                  {mashup.games.map((g) => g.shortName || g.name).join(" + ")} · played {timeAgo(playedAt)}
                </div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/m/${mashup.slug}`)}>
                Details
              </button>
              <button className="btn btn-primary btn-sm" onClick={() => startPlay(mashup)}>
                <Play size={14} fill="currentColor" /> Play again
              </button>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={Boolean(confirmUninstall)}
        onClose={() => setConfirmUninstall(null)}
        title={
          <>
            <Trash2 size={20} /> Uninstall {bySlug.get(confirmUninstall?.slug || "")?.title || "mashup"}?
          </>
        }
        subtitle="MashForge removes the recipe files it staged and restores anything it backed up. Your saves stay untouched."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setConfirmUninstall(null)}>
              Keep installed
            </button>
            <button
              className="btn btn-danger-solid"
              onClick={async () => {
                if (!confirmUninstall) return;
                const slug = confirmUninstall.slug;
                setConfirmUninstall(null);
                await uninstallMashup(slug);
              }}
            >
              <Trash2 size={15} /> Uninstall & restore files
            </button>
          </>
        }
      >
        <div className="uninstall-summary">
          <div>
            <span className="muted small">Installed version</span>
            <strong>v{confirmUninstall?.version}</strong>
          </div>
          <div>
            <span className="muted small">Files staged</span>
            <strong>{confirmUninstall?.manifest?.length || 0}</strong>
          </div>
          <div>
            <span className="muted small">Space freed</span>
            <strong>{formatBytes(confirmUninstall?.sizeBytes || 0)}</strong>
          </div>
        </div>
      </Modal>
    </div>
  );
}
