import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  ClipboardCopy,
  Download,
  FolderOpen,
  Gamepad2,
  Layers,
  Package,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  UploadCloud,
  Wrench,
} from "lucide-react";
import type { GameWorkspaceResponse, ModConflict, ModStatusEntry } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { EmptyState } from "../components/EmptyState";
import { Modal } from "../components/Modal";
import { classNames, formatBytes, timeAgo } from "../lib/format";

function supportClass(level?: string): string {
  if (level === "full") return "pill-green";
  if (level === "partial") return "pill-gold";
  if (level === "import-export") return "pill-blue";
  if (level === "unsupported" || level === "detection-only") return "pill-red";
  return "pill-muted";
}

function statusClass(status: string): string {
  if (status === "installed" || status === "ready") return "pill-green";
  if (status === "disabled") return "pill-muted";
  if (status === "conflict-detected" || status === "missing-dependency" || status === "version-incompatible") return "pill-red";
  if (status === "build-failed" || status === "installation-failed") return "pill-warn";
  return "pill-muted";
}

export function GameWorkspace() {
  const { slug = "" } = useParams();
  const navigate = useNavigate();
  const { toast } = useApp();
  const [data, setData] = useState<GameWorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [orderDraft, setOrderDraft] = useState<string[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");

  const load = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    try {
      const res = await apiClient.gameWorkspace(slug);
      setData(res);
      setOrderDraft(res.loadOrder.order);
    } catch (err) {
      toast({ kind: "error", title: "Could not load game workspace", text: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [slug, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const installByProject = useMemo(() => {
    const map = new Map<string, GameWorkspaceResponse["installs"][number]>();
    for (const install of data?.installs || []) map.set(install.projectId, install);
    return map;
  }, [data]);

  const projectName = (projectId: string) => data?.projects.find((project) => project.id === projectId)?.name || data?.installs.find((install) => install.projectId === projectId)?.projectId || projectId;

  const openCreate = () => {
    if (!data) return;
    const templates = data.adapter.templates || [];
    setCreateName(`${data.game.shortName || data.game.name} Mod`);
    setSelectedTemplateId(templates.find((template) => template.default)?.id || templates[0]?.id || "");
    setCreateOpen(true);
  };

  const createProject = async () => {
    if (!data) return;
    setBusy("create");
    try {
      const res = await apiClient.createProject({
        name: createName.trim() || `${data.game.name} Mod`,
        gameSlug: data.game.slug,
        description: `A real ${data.game.name} mod created from the game workspace.`,
        templateId: selectedTemplateId || undefined,
      });
      setCreateOpen(false);
      toast({ kind: "success", title: "Project created", text: res.project.name });
      navigate(`/projects/${res.project.id}`);
    } catch (err) {
      toast({ kind: "error", title: "Could not create project", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const verifyProject = async (projectId: string) => {
    setBusy(`verify-${projectId}`);
    try {
      const res = await apiClient.verifyProject(projectId, { install: false, uninstall: false });
      await load();
      toast({
        kind: res.report.status === "failed" ? "error" : "success",
        title: `Verification ${res.report.status}`,
        text: res.report.summary,
      });
    } catch (err) {
      toast({ kind: "error", title: "Verification failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const toggleFavorite = async () => {
    if (!data) return;
    setBusy("favorite");
    try {
      const res = await apiClient.favoriteLibraryGame(data.game.slug, !data.game.favorite);
      setData({ ...data, game: { ...data.game, favorite: res.favorite } });
    } catch (err) {
      toast({ kind: "error", title: "Could not update favorite", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const installProject = async (projectId: string) => {
    setBusy(`install-${projectId}`);
    try {
      await apiClient.installProject(projectId);
      await load();
      toast({ kind: "success", title: "Mod installed", text: projectName(projectId) });
    } catch (err) {
      toast({ kind: "error", title: "Install failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const toggleEnabled = async (entry: ModStatusEntry) => {
    setBusy(`toggle-${entry.projectId}`);
    try {
      if (entry.enabled) await apiClient.disableProject(entry.projectId);
      else await apiClient.enableProject(entry.projectId);
      await load();
      toast({ kind: "success", title: entry.enabled ? "Mod disabled" : "Mod enabled", text: entry.projectName });
    } catch (err) {
      toast({ kind: "error", title: "Could not change mod state", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const uninstall = async (projectId: string) => {
    if (!window.confirm(`Uninstall ${projectName(projectId)} and restore its backup?`)) return;
    setBusy(`uninstall-${projectId}`);
    try {
      await apiClient.uninstallProject(projectId);
      await load();
      toast({ kind: "success", title: "Mod uninstalled", text: projectName(projectId) });
    } catch (err) {
      toast({ kind: "error", title: "Could not uninstall", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const moveOrder = (index: number, direction: -1 | 1) => {
    const next = [...orderDraft];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setOrderDraft(next);
  };

  const saveOrder = async () => {
    if (!data) return;
    setBusy("order");
    try {
      const res = await apiClient.setModLoadOrder(data.game.slug, orderDraft);
      setOrderDraft(res.order);
      await load();
      toast({ kind: "success", title: "Load order saved", text: `${res.order.length} mods` });
    } catch (err) {
      toast({ kind: "error", title: "Could not save load order", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const resolveConflict = async (conflict: ModConflict, action: "disable-loser" | "keep-winner") => {
    setBusy(`conflict-${conflict.id}`);
    try {
      await apiClient.resolveModConflict({ gameSlug: conflict.gameSlug, conflictId: conflict.id, action });
      await load();
      toast({ kind: "success", title: action === "keep-winner" ? "Winner restored" : "Losing mod disabled", text: conflict.path });
    } catch (err) {
      toast({ kind: "error", title: "Could not resolve conflict", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="page game-workspace-page fade-in">
        <div className="v12-skeleton-grid">{Array.from({ length: 4 }).map((_, index) => <div className="skeleton-card" key={index} />)}</div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="page game-workspace-page fade-in">
        <EmptyState icon={<Gamepad2 size={36} />} title="Game workspace not found" text="Return to the Game Library and choose a game." actions={<button className="btn btn-primary" onClick={() => navigate("/games")}>Open Game Library</button>} />
      </div>
    );
  }

  const { game, adapter, compatibility, projects, installs, modStatus, loadOrder } = data;
  const unsupported = adapter.supportLevel === "unsupported" || adapter.supportLevel === "detection-only";
  const summary = modStatus.summary;

  return (
    <div className="page game-workspace-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <button className="btn btn-ghost btn-sm" onClick={() => navigate("/games")} style={{ marginBottom: 8 }}><ArrowLeft size={14} /> Game Library</button>
          <div className="v12-workspace-title">
            <img src={game.cover} alt="" className="v12-workspace-cover" onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} />
            <div>
              <h1 className="page-title">{game.name}</h1>
              <p className="page-sub">{adapter.name} · {adapter.id}</p>
              <div className="v12-chip-row">
                <span className={classNames("pill", supportClass(adapter.supportLevel))}>{adapter.supportLevel}</span>
                <span className={classNames("pill", game.installed ? "pill-green" : "pill-muted")}>{game.installed ? "Installed" : "Not installed"}</span>
                {game.installPath && <span className="pill pill-muted">{game.installPath}</span>}
              </div>
            </div>
          </div>
        </div>
        <div className="page-actions">
          <button className="btn btn-secondary" onClick={() => void toggleFavorite()} disabled={busy !== null}>
            <Star size={15} fill={game.favorite ? "currentColor" : "none"} /> {game.favorite ? "Favorited" : "Favorite"}
          </button>
          <button className="btn btn-secondary" onClick={() => navigate("/settings?tab=games")}><Settings2 size={15} /> Configure paths</button>
          <button className="btn btn-secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? "spin" : undefined} /> Refresh</button>
        </div>
      </div>

      {unsupported && (
        <div className="agent-safety-banner">
          <ShieldAlert size={18} />
          <div>This game is detection-only in MashForge. {adapter.supportNotes.join(" ")}</div>
        </div>
      )}

      {!unsupported && (
        <div className="v12-action-row">
          {adapter.capabilities.create && (
            <button className="btn btn-primary" onClick={openCreate} disabled={busy !== null}>
              {busy === "create" ? <span className="btn-spinner" /> : <Plus size={15} />} New mod project
            </button>
          )}
          <button className="btn btn-secondary" onClick={() => navigate(`/agent-bridge?project=${encodeURIComponent(projects[0]?.id || "")}`)} disabled={projects.length === 0}>
            <ClipboardCopy size={15} /> Copy to Agent
          </button>
          <button className="btn btn-secondary" onClick={() => navigate(`/upload?game=${encodeURIComponent(game.slug)}`)}><UploadCloud size={15} /> Upload / import mod</button>
          <button className="btn btn-secondary" onClick={() => navigate("/mods")}><Layers size={15} /> Open Mod Manager</button>
          <button className="btn btn-secondary" onClick={() => navigate(`/mod-catalog?game=${encodeURIComponent(game.slug)}`)}><Package size={15} /> Browse catalog</button>
        </div>
      )}

      <div className="v12-stat-grid">
        <div className="panel v12-stat-card"><span className="v12-stat-icon blue"><FolderOpen size={18} /></span><div><strong>{projects.length}</strong><span>projects</span></div></div>
        <div className="panel v12-stat-card"><span className="v12-stat-icon green"><CheckCircle2 size={18} /></span><div><strong>{installs.filter((install) => install.status === "installed").length}</strong><span>installed mods</span></div></div>
        <div className="panel v12-stat-card"><span className="v12-stat-icon muted"><Wrench size={18} /></span><div><strong>{installs.filter((install) => install.status === "disabled").length}</strong><span>disabled</span></div></div>
        <div className="panel v12-stat-card"><span className="v12-stat-icon red"><ShieldAlert size={18} /></span><div><strong>{modStatus.conflicts.length}</strong><span>conflicts</span></div></div>
        <div className="panel v12-stat-card"><span className="v12-stat-icon gold"><Layers size={18} /></span><div><strong>{summary.ready + summary.installed}</strong><span>ready / installed</span></div></div>
      </div>

      <div className="v12-two-col">
        <div className="v12-stack">
          <section className="panel v12-section">
            <div className="panel-head">
              <h2 className="panel-title"><ShieldAlert size={18} /> Compatibility</h2>
              <span className={classNames("pill", supportClass(adapter.supportLevel))}>{adapter.supportLevel}</span>
            </div>
            <div className="v12-chip-row">
              <span className={classNames("pill", compatibility.canCreate ? "pill-green" : "pill-muted")}>create: {compatibility.canCreate ? "yes" : "no"}</span>
              <span className={classNames("pill", compatibility.canInstall ? "pill-green" : "pill-muted")}>install: {compatibility.canInstall ? "yes" : "no"}</span>
              <span className={classNames("pill", compatibility.canLaunch ? "pill-green" : "pill-muted")}>launch: {compatibility.canLaunch ? "yes" : "no"}</span>
            </div>
            {compatibility.issues.map((issue) => <div className="warn-text small" key={issue}><AlertTriangle size={13} /> {issue}</div>)}
            {compatibility.warnings.map((warning) => <div className="muted small" key={warning}>· {warning}</div>)}
            {compatibility.notes.map((note) => <div className="muted small" key={note}>· {note}</div>)}
            <div className="v12-support-notes">
              {adapter.supportNotes.map((note) => <div className="muted small" key={note}>· {note}</div>)}
            </div>
            {adapter.creationNotes && adapter.creationNotes.length > 0 && (
              <div className="v12-support-notes">
                {adapter.creationNotes.map((note) => <div className="muted small" key={note}>· {note}</div>)}
              </div>
            )}
            {adapter.requirements.length > 0 && (
              <div className="v12-chip-row" style={{ marginTop: 8 }}>
                {adapter.requirements.map((requirement) => <span className="pill pill-muted" key={requirement}>{requirement}</span>)}
              </div>
            )}
            {adapter.templates && adapter.templates.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <div className="muted small" style={{ marginBottom: 4 }}>Creation templates ({adapter.templates.length})</div>
                <div className="v12-list">
                  {adapter.templates.map((template) => (
                    <div className="v12-row-card" key={template.id}>
                      <div className="v12-row-main">
                        <div className="v12-row-title">
                          {template.name}
                          <span className={classNames("pill", template.creationLevel === "native" ? "pill-green" : template.creationLevel === "source-project" ? "pill-gold" : "pill-blue")}>{template.creationLevel}</span>
                          {template.default && <span className="pill pill-muted">default</span>}
                        </div>
                        <div className="muted small">{template.description}</div>
                        <div className="muted small">Build: {template.buildRequirements.join(" ")}</div>
                        <div className="muted small">Limitations: {template.limitations.join(" ")}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="panel v12-section">
            <div className="panel-head">
              <h2 className="panel-title"><FolderOpen size={18} /> Projects <span className="pill pill-muted">{projects.length}</span></h2>
            </div>
            {projects.length === 0 ? (
              <div className="muted">No projects for this game yet. {adapter.capabilities.create ? "Create a new mod project or upload an existing mod." : "Upload an existing mod to import it."}</div>
            ) : (
              <div className="v12-list">
                {projects.map((project) => {
                  const install = installByProject.get(project.id);
                  const entry = modStatus.entries.find((item) => item.projectId === project.id);
                  return (
                    <div className="v12-row-card" key={project.id}>
                      <div className="v12-row-main">
                        <div className="v12-row-title">
                          {project.name}
                          <span className={classNames("pill", statusClass(entry?.status || project.status))}>{entry?.statusLabel || project.status}</span>
                          <span className="pill pill-muted">v{project.version}</span>
                          {project.templateId && <span className="pill pill-blue">{project.templateId}</span>}
                          {project.lastVerification && (
                            <span className={classNames("pill", project.lastVerification.status === "verified" ? "pill-green" : project.lastVerification.status === "failed" ? "pill-red" : "pill-gold")}>
                              verification: {project.lastVerification.status}
                            </span>
                          )}
                        </div>
                        <div className="muted small">Updated {timeAgo(project.updatedAt)} · {project.files.length} files</div>
                        {entry?.reasons.map((reason) => <div className="muted small" key={reason}>{reason}</div>)}
                      </div>
                      <div className="v12-row-actions">
                        <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/projects/${project.id}`)}>Open project</button>
                        <button className="btn btn-secondary btn-sm" onClick={() => void verifyProject(project.id)} disabled={busy !== null}>
                          {busy === `verify-${project.id}` ? <span className="btn-spinner" /> : <ShieldCheck size={13} />} Verify
                        </button>
                        <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/agent-bridge?project=${encodeURIComponent(project.id)}`)}>
                          <ClipboardCopy size={13} /> Copy to Agent
                        </button>
                        {!install && !unsupported && (
                          <button className="btn btn-primary btn-sm" onClick={() => void installProject(project.id)} disabled={busy !== null}><Download size={13} /> Install</button>
                        )}
                        {install && (
                          <button className="btn btn-secondary btn-sm" onClick={() => void toggleEnabled(entry!)} disabled={busy !== null || !entry}>
                            {install.status === "installed" ? "Disable" : "Enable"}
                          </button>
                        )}
                        {install && (
                          <button className="btn btn-ghost btn-sm" onClick={() => void uninstall(project.id)} disabled={busy !== null}><Trash2 size={13} /> Uninstall</button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel v12-section">
            <div className="panel-head">
              <h2 className="panel-title"><Package size={18} /> Installed mods <span className="pill pill-muted">{installs.length}</span></h2>
            </div>
            {installs.length === 0 ? (
              <div className="muted">No mods installed for this game.</div>
            ) : (
              <div className="v12-list">
                {installs.map((install) => (
                  <div className="v12-row-card" key={install.id}>
                    <div className="v12-row-main">
                      <div className="v12-row-title">
                        {projectName(install.projectId)}
                        <span className={classNames("pill", install.status === "installed" ? "pill-green" : install.status === "disabled" ? "pill-muted" : "pill-red")}>{install.status}</span>
                      </div>
                      <div className="muted small">{install.files.length} files · installed {timeAgo(install.installedAt)}</div>
                      <code className="v12-code-inline">{install.targetDir}</code>
                    </div>
                    <div className="v12-row-actions">
                      <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/projects/${install.projectId}`)}>Open project</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="v12-stack">
          <section className="panel v12-section">
            <div className="panel-head">
              <h2 className="panel-title"><Layers size={18} /> Load order</h2>
              <span className={classNames("pill", loadOrder.supportsLoadOrder ? "pill-green" : "pill-muted")}>{loadOrder.supportsLoadOrder ? "supported" : "not supported"}</span>
            </div>
            {!loadOrder.supportsLoadOrder ? (
              <div className="v12-note"><AlertTriangle size={15} /><div>{loadOrder.note}</div></div>
            ) : orderDraft.length === 0 ? (
              <div className="muted">Install at least one mod to manage load order.</div>
            ) : (
              <>
                <div className="v12-order-list">
                  {orderDraft.map((projectId, index) => {
                    const entry = modStatus.entries.find((item) => item.projectId === projectId);
                    return (
                      <div className="v12-order-row" key={projectId}>
                        <span className="v12-order-index">{index + 1}</span>
                        <div className="v12-order-name">
                          <strong>{projectName(projectId)}</strong>
                          <span className="muted small">{entry?.enabled ? "enabled" : "disabled"} · later entries load later</span>
                        </div>
                        <button className="btn btn-ghost btn-sm btn-icon" onClick={() => moveOrder(index, -1)} disabled={index === 0} title="Move earlier" aria-label="Move earlier"><ArrowUp size={14} /></button>
                        <button className="btn btn-ghost btn-sm btn-icon" onClick={() => moveOrder(index, 1)} disabled={index === orderDraft.length - 1} title="Move later" aria-label="Move later"><ArrowDown size={14} /></button>
                      </div>
                    );
                  })}
                </div>
                <div className="v12-section-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => void saveOrder()} disabled={busy !== null || orderDraft.join("|") === loadOrder.order.join("|")}>Save load order</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setOrderDraft(loadOrder.order)} disabled={busy !== null || orderDraft.join("|") === loadOrder.order.join("|")}>Reset</button>
                </div>
                <div className="muted small" style={{ marginTop: 8 }}>{loadOrder.note}</div>
              </>
            )}
          </section>

          {modStatus.conflicts.length > 0 && (
            <section className="panel v12-section">
              <div className="panel-head"><h2 className="panel-title"><ShieldAlert size={18} /> Conflicts <span className="pill pill-red">{modStatus.conflicts.length}</span></h2></div>
              <div className="v12-list">
                {modStatus.conflicts.map((conflict) => (
                  <div className="v12-row-card v12-conflict-card" key={conflict.id}>
                    <div className="v12-row-main">
                      <div className="v12-row-title"><AlertTriangle size={15} /> {conflict.path}</div>
                      <div className="muted small">{conflict.consequences}</div>
                      <div className="v12-chip-row">
                        {conflict.mods.map((mod) => (
                          <span className={classNames("pill", mod.projectId === conflict.winnerProjectId ? "pill-green" : "pill-muted")} key={mod.projectId}>
                            {mod.projectName}{mod.projectId === conflict.winnerProjectId ? " · winner" : ""}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="v12-row-actions">
                      <button className="btn btn-primary btn-sm" onClick={() => void resolveConflict(conflict, "disable-loser")} disabled={busy !== null}>Disable losers & restore winner</button>
                      <button className="btn btn-secondary btn-sm" onClick={() => void resolveConflict(conflict, "keep-winner")} disabled={busy !== null}>Keep winner</button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="panel v12-section">
            <div className="panel-head"><h2 className="panel-title"><Wrench size={18} /> Mod status</h2></div>
            {modStatus.entries.length === 0 ? (
              <div className="muted">No mod status entries yet.</div>
            ) : (
              <div className="v12-list">
                {modStatus.entries.map((entry) => (
                  <div className="v12-row-card" key={entry.projectId}>
                    <div className="v12-row-main">
                      <div className="v12-row-title">{entry.projectName} <span className={classNames("pill", statusClass(entry.status))}>{entry.statusLabel}</span></div>
                      {entry.reasons.map((reason) => <div className="muted small" key={reason}>{reason}</div>)}
                      {entry.dependencies.length > 0 && (
                        <div className="v12-chip-row">
                          {entry.dependencies.map((dep) => (
                            <span className={classNames("pill", dep.status === "ok" ? "pill-green" : dep.status === "optional-missing" ? "pill-muted" : "pill-red")} key={dep.id}>
                              {dep.name} · {dep.status}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        size="wide"
        title={<><Plus size={20} /> New mod project for {game.name}</>}
        subtitle="Choose a template. MashForge creates real project files you can edit, validate, build, install, and verify."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setCreateOpen(false)} disabled={busy === "create"}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void createProject()} disabled={busy === "create" || createName.trim().length < 2}>
              {busy === "create" ? <span className="btn-spinner" /> : <Plus size={15} />} Create project
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label className="field">
            <span>Project name</span>
            <input value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder={`${game.shortName || game.name} Mod`} />
          </label>
          {adapter.templates && adapter.templates.length > 0 && (
            <div className="field">
              <span>Template</span>
              <div className="v13-template-grid">
                {adapter.templates.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    className={classNames("v13-template-card", selectedTemplateId === template.id && "active")}
                    onClick={() => setSelectedTemplateId(template.id)}
                  >
                    <div className="v13-template-head">
                      <strong>{template.name}</strong>
                      <span className={classNames("pill", template.creationLevel === "native" ? "pill-green" : template.creationLevel === "source-project" ? "pill-gold" : "pill-blue")}>{template.creationLevel}</span>
                    </div>
                    <p>{template.description}</p>
                    <div className="v12-chip-row">
                      <span className="pill pill-muted">{template.modType}</span>
                      {template.default && <span className="pill pill-blue">default</span>}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
          {(() => {
            const template = (adapter.templates || []).find((item) => item.id === selectedTemplateId);
            if (!template) return null;
            return (
              <div className="v13-template-detail">
                <div><span className="muted small">Files</span><div className="v12-chip-row">{template.files.map((file) => <span className="pill pill-muted mono" key={file}>{file}</span>)}</div></div>
                <div><span className="muted small">Build requirements</span>{template.buildRequirements.map((line) => <div className="muted small" key={line}>· {line}</div>)}</div>
                <div><span className="muted small">Install method</span><div className="muted small">{template.installMethod}</div></div>
                <div><span className="muted small">Limitations</span>{template.limitations.map((line) => <div className="muted small" key={line}>· {line}</div>)}</div>
                {template.requiresTools.length > 0 && (
                  <div><span className="muted small">Requires tools</span><div className="v12-chip-row">{template.requiresTools.map((tool) => <span className="pill pill-gold" key={tool}>{tool}</span>)}</div></div>
                )}
              </div>
            );
          })()}
        </div>
      </Modal>
    </div>
  );
}
