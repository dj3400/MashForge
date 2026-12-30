import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Gamepad2,
  HardDrive,
  LibraryBig,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Star,
  Trash2,
  UploadCloud,
  Wrench,
} from "lucide-react";
import type { AdapterInfo, Game, LibraryGame, LibraryGamesResponse } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { Modal } from "../components/Modal";
import { EmptyState } from "../components/EmptyState";
import { classNames, formatBytes } from "../lib/format";

type Filter = "all" | "steam" | "epic" | "manual" | "supported" | "partial" | "importable" | "favorites" | "unsupported" | "missing";

function launcherLabel(game: Game): string {
  const source = game.launcher || game.source || "catalog";
  if (source === "steam") return "Steam";
  if (source === "epic") return "Epic";
  if (source === "manual") return "Manual";
  if (source === "demo") return "Demo";
  if (source === "gog") return "GOG";
  if (source === "xbox") return "Xbox";
  if (source === "riot") return "Riot";
  return "Catalog";
}

function statusLabel(game: LibraryGame): string {
  if (game.installStatus === "missing") return "Missing install";
  if (game.installed) return "Installed";
  return "Not installed";
}

function supportClass(level?: string): string {
  if (level === "full") return "pill-green";
  if (level === "partial") return "pill-gold";
  if (level === "import-export") return "pill-blue";
  if (level === "unsupported" || level === "detection-only") return "pill-red";
  return "pill-muted";
}

export function GameLibrary() {
  const navigate = useNavigate();
  const { toast } = useApp();
  const [data, setData] = useState<LibraryGamesResponse | null>(null);
  const [adapters, setAdapters] = useState<AdapterInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [configGame, setConfigGame] = useState<LibraryGame | null>(null);
  const [configInstallPath, setConfigInstallPath] = useState("");
  const [configExecutablePath, setConfigExecutablePath] = useState("");
  const [configModsDir, setConfigModsDir] = useState("");
  const [configSteamAppId, setConfigSteamAppId] = useState("");
  const [addGameOpen, setAddGameOpen] = useState(false);
  const [manualName, setManualName] = useState("");
  const [manualPath, setManualPath] = useState("");
  const [libraryModal, setLibraryModal] = useState<"steam" | "epic" | null>(null);
  const [libraryPath, setLibraryPath] = useState("");

  const load = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setLoading(true);
    try {
      const res = await apiClient.libraryGames();
      setData(res);
    } catch (err) {
      toast({ kind: "error", title: "Could not load game library", text: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
    apiClient
      .adapters()
      .then((res) => setAdapters(res.adapters || []))
      .catch(() => setAdapters([]));
  }, [load]);

  const adapterForGame = useCallback(
    (game: LibraryGame) => adapters.find((adapter) => adapter.id === game.adapterId) || adapters.find((adapter) => adapter.gameSlugs.includes(game.slug)),
    [adapters],
  );

  const rescan = async () => {
    setBusy("scan");
    try {
      await apiClient.scanGames();
      await load({ silent: true });
      toast({ kind: "success", title: "Game library refreshed", text: "Steam, Epic, and manual libraries were rescanned." });
    } catch (err) {
      toast({ kind: "error", title: "Scan failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const rescanLauncher = async (launcher: "steam" | "epic") => {
    setBusy(launcher);
    try {
      if (launcher === "steam") await apiClient.scanSteam();
      else await apiClient.scanEpic();
      await load({ silent: true });
      toast({ kind: "success", title: `${launcher === "steam" ? "Steam" : "Epic"} rescanned` });
    } catch (err) {
      toast({ kind: "error", title: "Launcher scan failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const addLibraryFolder = async () => {
    if (!libraryModal || !libraryPath.trim()) return;
    setBusy("add-library");
    try {
      if (libraryModal === "steam") await apiClient.addSteamLibrary(libraryPath.trim());
      else await apiClient.addEpicManifests(libraryPath.trim());
      setLibraryModal(null);
      setLibraryPath("");
      await load({ silent: true });
      toast({ kind: "success", title: "Folder added", text: "The library was rescanned." });
    } catch (err) {
      toast({ kind: "error", title: "Could not add folder", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const removeLibraryFolder = async (launcher: "steam" | "epic", path: string) => {
    setBusy(`remove-${path}`);
    try {
      if (launcher === "steam") await apiClient.removeSteamLibrary(path);
      else await apiClient.removeEpicManifests(path);
      await load({ silent: true });
      toast({ kind: "success", title: "Manual folder removed" });
    } catch (err) {
      toast({ kind: "error", title: "Could not remove folder", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const addManualGame = async () => {
    if (!manualName.trim()) return;
    setBusy("add-game");
    try {
      await apiClient.addGame({ name: manualName.trim(), path: manualPath.trim() || undefined });
      setAddGameOpen(false);
      setManualName("");
      setManualPath("");
      await load({ silent: true });
      toast({ kind: "success", title: "Game added to your library" });
    } catch (err) {
      toast({ kind: "error", title: "Could not add game", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const toggleFavorite = async (game: LibraryGame) => {
    setBusy(`favorite-${game.slug}`);
    try {
      const res = await apiClient.favoriteLibraryGame(game.slug, !game.favorite);
      setData((prev) =>
        prev
          ? {
              ...prev,
              games: prev.games.map((item) => (item.slug === game.slug ? { ...item, favorite: res.favorite } : item)),
              counts: { ...prev.counts, favorites: prev.games.filter((item) => (item.slug === game.slug ? res.favorite : item.favorite)).length },
            }
          : prev,
      );
    } catch (err) {
      toast({ kind: "error", title: "Could not update favorite", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const openConfig = (game: LibraryGame) => {
    setConfigGame(game);
    setConfigInstallPath(game.installPath && game.installPath !== "Demo library" ? game.installPath : "");
    setConfigExecutablePath(game.executablePath || "");
    setConfigModsDir(game.modsDir || "");
    setConfigSteamAppId(game.steamAppId || "");
  };

  const saveConfig = async () => {
    if (!configGame) return;
    setBusy("save-config");
    try {
      await apiClient.updateGame(configGame.slug, {
        installPath: configInstallPath.trim() || null,
        executablePath: configExecutablePath.trim() || null,
        modsDir: configModsDir.trim() || null,
        steamAppId: configSteamAppId.trim() || null,
      });
      setConfigGame(null);
      await load({ silent: true });
      toast({ kind: "success", title: "Game paths saved", text: configGame.name });
    } catch (err) {
      toast({ kind: "error", title: "Could not save paths", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const removeManualGame = async (game: LibraryGame) => {
    if (!window.confirm(`Remove ${game.name} from your manual library?`)) return;
    setBusy(`remove-game-${game.slug}`);
    try {
      await apiClient.removeGame(game.slug);
      await load({ silent: true });
      toast({ kind: "success", title: "Game removed", text: game.name });
    } catch (err) {
      toast({ kind: "error", title: "Could not remove game", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const games = data?.games ?? [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return games.filter((game) => {
      if (filter === "steam" && !(game.installed && game.source === "steam")) return false;
      if (filter === "epic" && !(game.installed && game.source === "epic")) return false;
      if (filter === "manual" && !(game.installed && game.source === "manual")) return false;
      if (filter === "supported" && game.moddingStatus !== "create") return false;
      if (filter === "partial" && game.supportLevel !== "partial") return false;
      if (filter === "importable" && game.moddingStatus === "unsupported") return false;
      if (filter === "favorites" && !game.favorite) return false;
      if (filter === "unsupported" && game.supportLevel !== "unsupported" && game.supportLevel !== "detection-only") return false;
      if (filter === "missing" && game.installStatus !== "missing") return false;
      if (q && !`${game.name} ${game.shortName} ${game.slug} ${launcherLabel(game)}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [filter, games, search]);

  const counts = data?.counts;
  const launchers = data?.launchers ?? [];
  const steam = launchers.find((item) => item.id === "steam");
  const epic = launchers.find((item) => item.id === "epic");

  return (
    <div className="page game-library-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">Game Library</h1>
          <p className="page-sub">Every game MashForge can find on this PC — Steam, Epic, manual installs, and catalog games — with real modding compatibility and a direct path into its workspace.</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-secondary" onClick={() => setAddGameOpen(true)}>
            <Plus size={15} /> Add game manually
          </button>
          <button className="btn btn-primary" onClick={() => void rescan()} disabled={busy === "scan"}>
            {busy === "scan" ? <span className="btn-spinner" /> : <RefreshCw size={15} />} Rescan libraries
          </button>
        </div>
      </div>

      <div className="library-stats">
        <div className="library-stat">
          <span className="library-stat-icon blue"><Gamepad2 size={18} /></span>
          <div><strong>{counts?.installed ?? 0}</strong><span>installed games</span></div>
        </div>
        <div className="library-stat">
          <span className="library-stat-icon purple"><HardDrive size={18} /></span>
          <div><strong>{counts?.steam ?? 0}</strong><span>Steam games</span></div>
        </div>
        <div className="library-stat">
          <span className="library-stat-icon green"><CheckCircle2 size={18} /></span>
          <div><strong>{counts?.epic ?? 0}</strong><span>Epic games</span></div>
        </div>
        <div className="library-stat">
          <span className="library-stat-icon gold"><Wrench size={18} /></span>
          <div><strong>{counts?.supported ?? 0}</strong><span>creation adapters</span></div>
        </div>
      </div>

      <div className="launcher-grid">
        {[steam, epic].filter(Boolean).map((launcher) => {
          const info = launcher!;
          return (
            <section className="panel launcher-panel" key={info.id}>
              <div className="panel-head">
                <h2 className="panel-title">
                  {info.id === "steam" ? <Gamepad2 size={18} /> : <LibraryBig size={18} />} {info.name}
                  <span className={classNames("pill", info.installed ? "pill-green" : "pill-muted")}>{info.installed ? "Detected" : "Not found"}</span>
                </h2>
                <div className="launcher-actions">
                  <button className="btn btn-secondary btn-sm" onClick={() => void rescanLauncher(info.id)} disabled={busy === info.id}>
                    {busy === info.id ? <span className="btn-spinner" /> : <RefreshCw size={13} />} Rescan
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => { setLibraryModal(info.id); setLibraryPath(""); }}>
                    <FolderOpen size={13} /> Add folder
                  </button>
                </div>
              </div>
              <div className="launcher-meta">
                <span><strong>{info.gameCount}</strong> installed</span>
                {info.missingCount > 0 && <span className="warn-text"><AlertTriangle size={13} /> {info.missingCount} missing</span>}
                <span className="muted small">{info.root || "No root detected"}</span>
              </div>
              {info.libraries.length > 0 && (
                <div className="launcher-libraries">
                  {info.libraries.map((library) => (
                    <div className="launcher-library-row" key={library.path}>
                      <span className={classNames("pill", library.exists ? "pill-green" : "pill-red")}>{library.exists ? "OK" : "Missing"}</span>
                      <span className="launcher-library-path" title={library.path}>{library.path}</span>
                      <span className="muted small">{library.appCount} apps · {library.source}</span>
                      {library.source === "manual" && (
                        <button className="btn btn-ghost btn-sm btn-icon" title="Remove manual folder" onClick={() => void removeLibraryFolder(info.id, library.path)}>
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {info.errors.length > 0 && (
                <div className="launcher-errors">
                  {info.errors.slice(0, 3).map((error) => <div key={error} className="warn-text"><AlertTriangle size={13} /> {error}</div>)}
                </div>
              )}
              <p className="muted small launcher-note">{info.notes[0]}</p>
            </section>
          );
        })}
      </div>

      <div className="library-toolbar">
        <div className="tabs">
          {([
            ["all", "All games", games.length],
            ["steam", "Steam", counts?.steam ?? 0],
            ["epic", "Epic", counts?.epic ?? 0],
            ["manual", "Manual", counts?.manual ?? 0],
            ["supported", "Mod workspace", counts?.supported ?? 0],
            ["partial", "Partial", games.filter((g) => g.supportLevel === "partial").length],
            ["importable", "Import", games.filter((g) => g.moddingStatus !== "unsupported").length],
            ["favorites", "Favorites", games.filter((g) => g.favorite).length],
            ["unsupported", "Unsupported", games.filter((g) => g.supportLevel === "unsupported" || g.supportLevel === "detection-only").length],
            ["missing", "Missing", games.filter((g) => g.installStatus === "missing").length],
          ] as [Filter, string, number][]).map(([id, label, count]) => (
            <button key={id} className={classNames("tab", filter === id && "active")} onClick={() => setFilter(id)}>
              {label} <span className="tab-count">{count}</span>
            </button>
          ))}
        </div>
        <div className="library-search">
          <Search size={15} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search games, launchers, slugs…" />
        </div>
      </div>

      {loading ? (
        <div className="mashup-grid">
          {Array.from({ length: 6 }).map((_, index) => <div className="skeleton-card" key={index} />)}
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Gamepad2 size={36} />}
          title="No games match this view"
          text="Rescan your libraries, add a Steam library folder or Epic manifest folder, or add a game manually with its install path."
          actions={
            <>
              <button className="btn btn-primary" onClick={() => void rescan()}><RefreshCw size={15} /> Rescan libraries</button>
              <button className="btn btn-secondary" onClick={() => setAddGameOpen(true)}><Plus size={15} /> Add game manually</button>
            </>
          }
        />
      ) : (
        <div className="game-library-grid">
          {filtered.map((game) => {
            const missing = game.installStatus === "missing";
            const issues = [...game.compatibility.issues, ...game.compatibility.warnings];
            return (
              <article className={classNames("panel game-card", missing && "game-card-missing")} key={game.slug}>
                <div className="game-card-head">
                  <img src={game.cover} alt="" className="game-card-cover" onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} />
                  <div className="game-card-title">
                    <div className="game-card-name">{game.name}</div>
                    <div className="game-card-badges">
                      <span className="pill pill-blue">{launcherLabel(game)}</span>
                      <span className={classNames("pill", missing ? "pill-red" : game.installed ? "pill-green" : "pill-muted")}>{statusLabel(game)}</span>
                      <span className={classNames("pill", supportClass(game.supportLevel))}>{game.supportLevel || "import-export"}</span>
                      <span className={classNames("pill", game.moddingStatus === "create" ? "pill-green" : game.moddingStatus === "import" ? "pill-gold" : "pill-muted")}>
                        {game.moddingStatus === "create" ? "Creation adapter" : game.moddingStatus === "import" ? "Import only" : "Unsupported"}
                      </span>
                      {game.modStatus && <span className="pill pill-muted">{game.modStatus}</span>}
                    </div>
                  </div>
                  <button className="btn btn-ghost btn-sm btn-icon" onClick={() => void toggleFavorite(game)} disabled={busy !== null} title={game.favorite ? "Remove favorite" : "Favorite"} aria-label={game.favorite ? "Remove favorite" : "Favorite"}>
                    <Star size={16} fill={game.favorite ? "currentColor" : "none"} />
                  </button>
                </div>
                <div className="game-card-path" title={game.installPath || ""}>
                  <FolderOpen size={13} /> {game.installPath || "No install path configured"}
                </div>
                <div className="game-card-meta">
                  <span><Wrench size={13} /> {game.adapterName}</span>
                  {game.installSizeBytes ? <span>{formatBytes(game.installSizeBytes)}</span> : null}
                  {game.projectCount > 0 && <span>{game.projectCount} project{game.projectCount === 1 ? "" : "s"}</span>}
                  {game.installedModCount > 0 && <span>{game.installedModCount} installed mod{game.installedModCount === 1 ? "" : "s"}</span>}
                </div>
                <div className="game-card-formats">
                  {game.supportedFormats.slice(0, 4).map((format) => <span className="format-chip" key={format}>{format}</span>)}
                  {(() => {
                    const adapter = adapterForGame(game);
                    if (!adapter?.templates || adapter.templates.length === 0) return null;
                    return <span className="format-chip">{adapter.templates.length} template{adapter.templates.length === 1 ? "" : "s"}</span>;
                  })()}
                </div>
                {issues.length > 0 && (
                  <div className="game-card-issues">
                    {issues.slice(0, 2).map((issue) => <div key={issue} className={classNames("small", game.compatibility.issues.includes(issue) ? "warn-text" : "muted")}><AlertTriangle size={12} /> {issue}</div>)}
                  </div>
                )}
                {game.projects.length > 0 && (
                  <div className="game-card-projects">
                    {game.projects.slice(0, 3).map((project) => (
                      <button key={project.id} className="project-chip" onClick={() => navigate(`/projects/${project.id}`)}>
                        {project.name} <span className="muted">· {project.status}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="game-card-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => navigate(`/games/${encodeURIComponent(game.slug)}`)} disabled={missing}>
                    <ExternalLink size={13} /> Game workspace
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/upload?game=${encodeURIComponent(game.slug)}`)}>
                    <UploadCloud size={13} /> Upload
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => openConfig(game)}>
                    <Settings2 size={13} /> Configure
                  </button>
                  {game.source === "manual" && (
                    <button className="btn btn-ghost btn-sm btn-icon" title="Remove manual game" onClick={() => void removeManualGame(game)}>
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(configGame)}
        onClose={() => setConfigGame(null)}
        title={<><Settings2 size={20} /> Configure {configGame?.name}</>}
        subtitle="MashForge only reads these paths during discovery. Installs and uninstalls use backups and never edit game files during scanning."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setConfigGame(null)}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void saveConfig()} disabled={busy === "save-config"}>
              {busy === "save-config" ? <span className="btn-spinner" /> : <CheckCircle2 size={15} />} Save paths
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label className="field"><span>Install path</span><input value={configInstallPath} onChange={(e) => setConfigInstallPath(e.target.value)} placeholder="C:\Program Files (x86)\Steam\steamapps\common\Game" /></label>
          <label className="field"><span>Executable / launcher path</span><input value={configExecutablePath} onChange={(e) => setConfigExecutablePath(e.target.value)} placeholder="Optional: game.exe or launcher.exe" /></label>
          <label className="field"><span>Mods folder</span><input value={configModsDir} onChange={(e) => setConfigModsDir(e.target.value)} placeholder="Optional: folder the game loads mods from" /></label>
          <label className="field"><span>Steam App ID</span><input value={configSteamAppId} onChange={(e) => setConfigSteamAppId(e.target.value)} placeholder="Optional: 489830" /></label>
        </div>
      </Modal>

      <Modal
        open={addGameOpen}
        onClose={() => setAddGameOpen(false)}
        title={<><Plus size={20} /> Add a game manually</>}
        subtitle="Use this when automatic Steam or Epic discovery cannot identify a game. MashForge keeps manual entries across rescans."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setAddGameOpen(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void addManualGame()} disabled={busy === "add-game" || !manualName.trim()}>
              {busy === "add-game" ? <span className="btn-spinner" /> : <Plus size={15} />} Add game
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label className="field"><span>Game name</span><input value={manualName} onChange={(e) => setManualName(e.target.value)} placeholder="My Game" /></label>
          <label className="field"><span>Install folder (optional)</span><input value={manualPath} onChange={(e) => setManualPath(e.target.value)} placeholder="D:\Games\My Game" /></label>
        </div>
      </Modal>

      <Modal
        open={Boolean(libraryModal)}
        onClose={() => setLibraryModal(null)}
        title={<><FolderOpen size={20} /> Add {libraryModal === "steam" ? "Steam library folder" : "Epic manifest folder"}</>}
        subtitle={libraryModal === "steam" ? "Choose a folder that contains steamapps (for example D:\\SteamLibrary). MashForge reads it without modifying it." : "Choose the folder that contains Epic .item manifests (usually C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests)."}
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setLibraryModal(null)}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void addLibraryFolder()} disabled={busy === "add-library" || !libraryPath.trim()}>
              {busy === "add-library" ? <span className="btn-spinner" /> : <FolderOpen size={15} />} Add folder & rescan
            </button>
          </>
        }
      >
        <label className="field"><span>Folder path</span><input value={libraryPath} onChange={(e) => setLibraryPath(e.target.value)} placeholder={libraryModal === "steam" ? "D:\\SteamLibrary" : "C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests"} /></label>
      </Modal>
    </div>
  );
}
