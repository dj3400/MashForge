import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  GitBranch,
  Layers,
  Link2,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Wrench,
} from "lucide-react";
import type { ModConflict, ModManagerState, ModProject, ModStatusEntry } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { EmptyState } from "../components/EmptyState";
import { classNames } from "../lib/format";

function statusClass(status: string): string {
  if (status === "installed" || status === "ready") return "pill-green";
  if (status === "disabled") return "pill-muted";
  if (status === "conflict-detected" || status === "missing-dependency" || status === "version-incompatible") return "pill-red";
  if (status === "build-failed" || status === "installation-failed") return "pill-warn";
  return "pill-muted";
}

export function ModManager() {
  const navigate = useNavigate();
  const { toast } = useApp();
  const [state, setState] = useState<ModManagerState | null>(null);
  const [projects, setProjects] = useState<ModProject[]>([]);
  const [gameNames, setGameNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [gameFilter, setGameFilter] = useState("all");
  const [orderGame, setOrderGame] = useState("");
  const [orderDraft, setOrderDraft] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [statusRes, libraryRes, projectsRes] = await Promise.all([
        apiClient.modStatus(),
        apiClient.libraryGames().catch(() => null),
        apiClient.projects().catch(() => ({ projects: [] })),
      ]);
      setState(statusRes);
      setProjects(projectsRes.projects || []);
      if (libraryRes) {
        const names: Record<string, string> = {};
        for (const game of libraryRes.games) names[game.slug] = game.name;
        setGameNames(names);
      }
      const games = [...new Set(statusRes.entries.map((entry) => entry.gameSlug))];
      setOrderGame((prev) => (prev && games.includes(prev) ? prev : games[0] || ""));
    } catch (err) {
      toast({ kind: "error", title: "Could not load Mod Manager", text: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadOrder = useMemo(() => state?.loadOrder.find((item) => item.gameSlug === orderGame) || null, [orderGame, state]);
  useEffect(() => {
    setOrderDraft(loadOrder?.order || []);
  }, [loadOrder]);

  const entries = useMemo(() => {
    if (!state) return [];
    return state.entries.filter((entry) => gameFilter === "all" || entry.gameSlug === gameFilter);
  }, [gameFilter, state]);

  const games = useMemo(() => {
    if (!state) return [];
    return [...new Set(state.entries.map((entry) => entry.gameSlug))].sort((a, b) => (gameNames[a] || a).localeCompare(gameNames[b] || b));
  }, [gameNames, state]);

  const projectName = (projectId: string) => state?.entries.find((entry) => entry.projectId === projectId)?.projectName || projectId;

  const moveOrder = (index: number, direction: -1 | 1) => {
    const next = [...orderDraft];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setOrderDraft(next);
  };

  const saveOrder = async () => {
    if (!orderGame) return;
    setBusy("order");
    try {
      const res = await apiClient.setModLoadOrder(orderGame, orderDraft);
      setOrderDraft(res.order);
      await load();
      toast({ kind: "success", title: "Load order saved", text: `${gameNames[orderGame] || orderGame} · ${res.order.length} mods` });
    } catch (err) {
      toast({ kind: "error", title: "Could not save load order", text: err instanceof Error ? err.message : undefined });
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

  const uninstall = async (entry: ModStatusEntry) => {
    if (!window.confirm(`Uninstall ${entry.projectName} and restore its backup?`)) return;
    setBusy(`uninstall-${entry.projectId}`);
    try {
      await apiClient.uninstallProject(entry.projectId);
      await load();
      toast({ kind: "success", title: "Mod uninstalled", text: entry.projectName });
    } catch (err) {
      toast({ kind: "error", title: "Could not uninstall mod", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const resolveConflict = async (conflict: ModConflict, action: "disable-loser" | "keep-winner") => {
    setBusy(`conflict-${conflict.id}`);
    try {
      const res = await apiClient.resolveModConflict({ gameSlug: conflict.gameSlug, conflictId: conflict.id, action });
      setState(res.state);
      toast({
        kind: "success",
        title: action === "keep-winner" ? "Winner restored" : "Losing mod disabled",
        text: `${conflict.winnerName} now owns ${conflict.path}`,
      });
    } catch (err) {
      toast({ kind: "error", title: "Could not resolve conflict", text: err instanceof Error ? err.message : undefined });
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

  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const summary = state?.summary;
  const total = state?.entries.length ?? 0;

  return (
    <div className="page mod-manager-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">Mod Manager</h1>
          <p className="page-sub">One place for installed mods, dependencies, conflicts, and load order across every supported game. Every change is backed up before files move.</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} className={loading ? "spin" : undefined} /> Refresh
          </button>
        </div>
      </div>

      <div className="v12-stat-grid">
        <div className="panel v12-stat-card"><span className="v12-stat-icon blue"><Layers size={18} /></span><div><strong>{total}</strong><span>mod projects</span></div></div>
        <div className="panel v12-stat-card"><span className="v12-stat-icon green"><CheckCircle2 size={18} /></span><div><strong>{summary?.installed ?? 0}</strong><span>installed</span></div></div>
        <div className="panel v12-stat-card"><span className="v12-stat-icon muted"><Wrench size={18} /></span><div><strong>{summary?.disabled ?? 0}</strong><span>disabled</span></div></div>
        <div className="panel v12-stat-card"><span className="v12-stat-icon red"><ShieldAlert size={18} /></span><div><strong>{state?.conflicts.length ?? 0}</strong><span>conflicts</span></div></div>
        <div className="panel v12-stat-card"><span className="v12-stat-icon gold"><Link2 size={18} /></span><div><strong>{(summary?.["missing-dependency"] ?? 0) + (summary?.["version-incompatible"] ?? 0)}</strong><span>dependency issues</span></div></div>
      </div>

      {loading && !state ? (
        <div className="v12-skeleton-grid">{Array.from({ length: 4 }).map((_, index) => <div className="skeleton-card" key={index} />)}</div>
      ) : !state || state.entries.length === 0 ? (
        <EmptyState
          icon={<Layers size={36} />}
          title="No mod projects yet"
          text="Create a mod project or import an existing mod, then install it to see dependency, conflict, and load-order management here."
          actions={<button className="btn btn-primary" onClick={() => navigate("/games")}>Open Game Library</button>}
        />
      ) : (
        <>
          <div className="v12-toolbar">
            <div className="tabs">
              <button className={classNames("tab", gameFilter === "all" && "active")} onClick={() => setGameFilter("all")}>
                All games <span className="tab-count">{state.entries.length}</span>
              </button>
              {games.map((slug) => (
                <button key={slug} className={classNames("tab", gameFilter === slug && "active")} onClick={() => setGameFilter(slug)}>
                  {gameNames[slug] || slug} <span className="tab-count">{state.entries.filter((entry) => entry.gameSlug === slug).length}</span>
                </button>
              ))}
            </div>
          </div>

          {state.conflicts.length > 0 && (
            <section className="panel v12-section">
              <div className="panel-head">
                <h2 className="panel-title"><ShieldAlert size={18} /> Conflicts <span className="pill pill-red">{state.conflicts.length}</span></h2>
              </div>
              <div className="v12-list">
                {state.conflicts.map((conflict) => (
                  <div className="v12-row-card v12-conflict-card" key={conflict.id}>
                    <div className="v12-row-main">
                      <div className="v12-row-title"><AlertTriangle size={15} /> {conflict.path}</div>
                      <div className="muted small">{conflict.consequences}</div>
                      <div className="muted small">{conflict.resolution}</div>
                      <div className="v12-chip-row">
                        {conflict.mods.map((mod) => (
                          <span className={classNames("pill", mod.projectId === conflict.winnerProjectId ? "pill-green" : "pill-muted")} key={mod.projectId}>
                            {mod.projectName}{mod.projectId === conflict.winnerProjectId ? " · winner" : ""}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="v12-row-actions">
                      <button className="btn btn-primary btn-sm" onClick={() => void resolveConflict(conflict, "disable-loser")} disabled={busy !== null}>
                        Disable losers & restore winner
                      </button>
                      <button className="btn btn-secondary btn-sm" onClick={() => void resolveConflict(conflict, "keep-winner")} disabled={busy !== null}>
                        Keep winner
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="v12-two-col">
            <section className="panel v12-section">
              <div className="panel-head">
                <h2 className="panel-title"><Layers size={18} /> Mods <span className="pill pill-muted">{entries.length}</span></h2>
              </div>
              {entries.length === 0 ? (
                <div className="muted">No mods for this game filter.</div>
              ) : (
                <div className="v12-list">
                  {entries.map((entry) => (
                    <div className="v12-row-card" key={entry.projectId}>
                      <div className="v12-row-main">
                        <div className="v12-row-title">
                          {entry.projectName}
                          <span className={classNames("pill", statusClass(entry.status))}>{entry.statusLabel}</span>
                          {entry.loadOrder !== null && <span className="pill pill-muted">order #{entry.loadOrder}</span>}
                          {projectById.get(entry.projectId)?.lastVerification && (
                            <span
                              className={classNames(
                                "pill",
                                projectById.get(entry.projectId)!.lastVerification!.status === "verified"
                                  ? "pill-green"
                                  : projectById.get(entry.projectId)!.lastVerification!.status === "failed"
                                    ? "pill-red"
                                    : "pill-gold",
                              )}
                            >
                              verification: {projectById.get(entry.projectId)!.lastVerification!.status}
                            </span>
                          )}
                        </div>
                        <div className="v12-chip-row">
                          <span className="pill pill-blue">{gameNames[entry.gameSlug] || entry.gameSlug}</span>
                          <span className="pill pill-muted">{entry.adapterName}</span>
                          {entry.installed && <span className={classNames("pill", entry.enabled ? "pill-green" : "pill-muted")}>{entry.enabled ? "enabled" : "disabled"}</span>}
                        </div>
                        {entry.reasons.map((reason) => <div className="muted small" key={reason}>{reason}</div>)}
                        {entry.suggestions.map((suggestion) => <div className="small v12-suggestion" key={suggestion}>{suggestion}</div>)}
                        {entry.dependencies.length > 0 && (
                          <div className="v12-deps">
                            {entry.dependencies.map((dep) => (
                              <span className={classNames("pill", dep.status === "ok" ? "pill-green" : dep.status === "optional-missing" ? "pill-muted" : "pill-red")} key={dep.id}>
                                {dep.name}{dep.expectedVersion ? ` ${dep.expectedVersion}` : ""} · {dep.status}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="v12-row-actions">
                        <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/projects/${entry.projectId}`)}>Open project</button>
                        <button className="btn btn-secondary btn-sm" onClick={() => void verifyProject(entry.projectId)} disabled={busy !== null}>
                          {busy === `verify-${entry.projectId}` ? <span className="btn-spinner" /> : <ShieldAlert size={13} />} Verify
                        </button>
                        {entry.installed && (
                          <button className="btn btn-secondary btn-sm" onClick={() => void toggleEnabled(entry)} disabled={busy !== null}>
                            {entry.enabled ? "Disable" : "Enable"}
                          </button>
                        )}
                        {entry.installed && (
                          <button className="btn btn-ghost btn-sm" onClick={() => void uninstall(entry)} disabled={busy !== null}>
                            <Trash2 size={13} /> Uninstall
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <div className="v12-stack">
              <section className="panel v12-section">
                <div className="panel-head">
                  <h2 className="panel-title"><GitBranch size={18} /> Load order</h2>
                  {orderGame && <span className="pill pill-blue">{gameNames[orderGame] || orderGame}</span>}
                </div>
                {games.length > 1 && (
                  <label className="field" style={{ marginBottom: 10 }}>
                    <span>Game</span>
                    <select value={orderGame} onChange={(e) => setOrderGame(e.target.value)}>
                      {games.map((slug) => <option key={slug} value={slug}>{gameNames[slug] || slug}</option>)}
                    </select>
                  </label>
                )}
                {!loadOrder ? (
                  <div className="muted">Select a game with installed mods to manage load order.</div>
                ) : !loadOrder.supportsLoadOrder ? (
                  <div className="v12-note">
                    <AlertTriangle size={15} />
                    <div>{loadOrder.note}</div>
                  </div>
                ) : orderDraft.length === 0 ? (
                  <div className="muted">No installed mods for this game yet.</div>
                ) : (
                  <>
                    <div className="v12-order-list">
                      {orderDraft.map((projectId, index) => {
                        const entry = state.entries.find((item) => item.projectId === projectId);
                        return (
                          <div className="v12-order-row" key={projectId}>
                            <span className="v12-order-index">{index + 1}</span>
                            <div className="v12-order-name">
                              <strong>{projectName(projectId)}</strong>
                              <span className="muted small">{entry?.enabled ? "enabled" : "disabled"} · later entries load later</span>
                            </div>
                            <button className="btn btn-ghost btn-sm btn-icon" onClick={() => moveOrder(index, -1)} disabled={index === 0} title="Move earlier" aria-label="Move earlier">
                              <ArrowUp size={14} />
                            </button>
                            <button className="btn btn-ghost btn-sm btn-icon" onClick={() => moveOrder(index, 1)} disabled={index === orderDraft.length - 1} title="Move later" aria-label="Move later">
                              <ArrowDown size={14} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    <div className="v12-section-actions">
                      <button className="btn btn-primary btn-sm" onClick={() => void saveOrder()} disabled={busy !== null || orderDraft.join("|") === loadOrder.order.join("|")}>
                        Save load order
                      </button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setOrderDraft(loadOrder.order)} disabled={busy !== null || orderDraft.join("|") === loadOrder.order.join("|")}>
                        Reset
                      </button>
                    </div>
                    <div className="muted small" style={{ marginTop: 8 }}>{loadOrder.note}</div>
                  </>
                )}
              </section>

              {state.duplicates.length > 0 && (
                <section className="panel v12-section">
                  <div className="panel-head"><h2 className="panel-title"><AlertTriangle size={18} /> Duplicates</h2></div>
                  <div className="v12-list">
                    {state.duplicates.map((duplicate, index) => (
                      <div className="v12-note" key={`${duplicate.reason}-${index}`}>
                        <AlertTriangle size={15} />
                        <div>{duplicate.message}</div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <section className="panel v12-section">
                <div className="panel-head"><h2 className="panel-title"><Link2 size={18} /> Dependency graph</h2></div>
                {state.dependencyGraph.edges.length === 0 ? (
                  <div className="muted">No declared dependencies between projects yet. Add them in <code>mashforge.mod.json</code>.</div>
                ) : (
                  <div className="v12-list">
                    {state.dependencyGraph.edges.map((edge, index) => (
                      <div className="v12-edge-row" key={`${edge.from}-${edge.to}-${index}`}>
                        <span>{projectName(edge.from)}</span>
                        <span className="muted">→</span>
                        <span>{projectName(edge.to)}</span>
                        <span className={classNames("pill", edge.satisfied ? "pill-green" : "pill-red")}>{edge.satisfied ? "satisfied" : "missing"}</span>
                        {edge.expectedVersion && <span className="muted small">{edge.expectedVersion}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
