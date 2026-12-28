import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  GitMerge,
  History,
  LoaderCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  Users,
  XCircle,
} from "lucide-react";
import type { AgentRole, AgentRoleDefinition, ExternalAgentConfig, ModProject, Orchestration, OrchestrationDetail, OrchestrationTask } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { EmptyState } from "../components/EmptyState";
import { classNames, timeAgo } from "../lib/format";

function statusClass(status: string): string {
  if (status === "completed" || status === "merged") return "pill-green";
  if (status === "running" || status === "queued") return "pill-blue";
  if (status === "review") return "pill-gold";
  if (status === "failed" || status === "rejected") return "pill-red";
  return "pill-muted";
}

function taskStatusClass(status: string): string {
  if (status === "completed" || status === "merged") return "pill-green";
  if (status === "running" || status === "queued") return "pill-blue";
  if (status === "failed" || status === "rejected") return "pill-red";
  return "pill-muted";
}

export function MultiAgent() {
  const navigate = useNavigate();
  const { toast } = useApp();
  const [projects, setProjects] = useState<ModProject[]>([]);
  const [agents, setAgents] = useState<ExternalAgentConfig[]>([]);
  const [orchestrations, setOrchestrations] = useState<Orchestration[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<OrchestrationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [projectId, setProjectId] = useState("");
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [mode, setMode] = useState<"auto" | "custom">("auto");
  const [autoMode, setAutoMode] = useState<"agent" | "copy-to-agent">("agent");
  const [autoAgentId, setAutoAgentId] = useState("");
  const [roles, setRoles] = useState<AgentRoleDefinition[]>([]);
  const [customTasks, setCustomTasks] = useState<{ title: string; prompt: string; agentId: string; role: AgentRole; mode: "agent" | "copy-to-agent" }[]>([
    { title: "Task 1", prompt: "", agentId: "", role: "developer", mode: "agent" },
  ]);
  const [strategy, setStrategy] = useState<"fail-on-conflict" | "last-wins">("fail-on-conflict");

  const approvedAgents = useMemo(() => agents.filter((agent) => agent.approved && agent.enabled), [agents]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [projectsRes, agentsRes, orchRes, rolesRes] = await Promise.all([
        apiClient.projects(),
        apiClient.agents(),
        apiClient.orchestrations(),
        apiClient.agentBridgeRoles().catch(() => ({ roles: [] })),
      ]);
      setProjects(projectsRes.projects);
      setAgents(agentsRes.agents || []);
      setOrchestrations(orchRes.orchestrations);
      setRoles(rolesRes.roles || []);
      setProjectId((prev) => prev || projectsRes.projects[0]?.id || "");
      const firstApproved = (agentsRes.agents || []).find((agent) => agent.approved && agent.enabled);
      setCustomTasks((prev) => prev.map((task) => ({ ...task, agentId: task.agentId || firstApproved?.id || "" })));
      setAutoAgentId((prev) => prev || firstApproved?.id || "");
      setSelectedId((prev) => prev || orchRes.orchestrations[0]?.id || "");
    } catch (err) {
      toast({ kind: "error", title: "Could not load Multi-Agent", text: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadDetail = useCallback(
    async (id: string) => {
      if (!id) {
        setDetail(null);
        return;
      }
      try {
        const res = await apiClient.orchestration(id);
        setDetail(res.orchestration);
        setOrchestrations((prev) => prev.map((item) => (item.id === id ? res.orchestration : item)));
      } catch (err) {
        toast({ kind: "error", title: "Could not load orchestration", text: err instanceof Error ? err.message : undefined });
      }
    },
    [toast],
  );

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else setDetail(null);
  }, [loadDetail, selectedId]);

  useEffect(() => {
    if (!detail || !selectedId) return;
    const active = detail.status === "queued" || detail.status === "running" || detail.tasks.some((task) => task.status === "queued" || task.status === "running");
    if (!active) return;
    const timer = window.setInterval(() => void loadDetail(selectedId), 1000);
    return () => window.clearInterval(timer);
  }, [detail, loadDetail, selectedId]);

  const create = async () => {
    if (!projectId) {
      toast({ kind: "warn", title: "Choose a project" });
      return;
    }
    if (!prompt.trim()) {
      toast({ kind: "warn", title: "Describe what the agents should do" });
      return;
    }
    const autoCopyTasks =
      mode === "auto" && autoMode === "copy-to-agent"
        ? [
            {
              title: "Inspect and plan",
              role: "researcher" as AgentRole,
              mode: "copy-to-agent" as const,
              prompt: `Inspect the project and write a concise implementation plan to package/ORCHESTRATION_PLAN.md. Do not modify other files. User request: ${prompt.trim()}`,
            },
            {
              title: "Implement changes",
              role: "developer" as AgentRole,
              mode: "copy-to-agent" as const,
              prompt: `Implement the requested changes in the project package. User request: ${prompt.trim()}`,
            },
            {
              title: "Validate and build",
              role: "tester" as AgentRole,
              mode: "copy-to-agent" as const,
              prompt: `Validate the project and build it. Fix any issues you find. User request: ${prompt.trim()}`,
            },
          ]
        : undefined;
    const tasks =
      mode === "custom"
        ? customTasks
            .filter((task) => task.prompt.trim())
            .map((task, index) => ({
              title: task.title.trim() || `Task ${index + 1}`,
              prompt: task.prompt.trim(),
              agentId: task.mode === "copy-to-agent" ? undefined : task.agentId || approvedAgents[0]?.id,
              role: task.role,
              mode: task.mode,
            }))
        : autoCopyTasks;
    if (mode === "custom" && (!tasks || tasks.length === 0)) {
      toast({ kind: "warn", title: "Add at least one custom task prompt" });
      return;
    }
    const needsExternalAgent = mode === "auto" ? autoMode === "agent" : (tasks || []).some((task) => task.mode !== "copy-to-agent");
    if (needsExternalAgent && approvedAgents.length === 0) {
      toast({ kind: "warn", title: "No approved external agents", text: "Approve an external agent in Agent Manager, or switch tasks to Copy to Agent mode." });
      return;
    }
    setBusy("create");
    try {
      const res = await apiClient.createOrchestration(projectId, {
        title: title.trim() || undefined,
        prompt: prompt.trim(),
        agentId: mode === "auto" && autoMode === "agent" ? autoAgentId || approvedAgents[0]?.id : undefined,
        autoSplit: mode === "auto" && autoMode === "agent",
        tasks,
      });
      setSelectedId(res.orchestration.id);
      setDetail(res.orchestration);
      setOrchestrations((prev) => [res.orchestration, ...prev.filter((item) => item.id !== res.orchestration.id)]);
      setTitle("");
      setPrompt("");
      toast({ kind: "success", title: "Orchestration started", text: `${res.orchestration.tasks.length} isolated task${res.orchestration.tasks.length === 1 ? "" : "s"} running` });
    } catch (err) {
      toast({ kind: "error", title: "Could not start orchestration", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const reviewTask = async (task: OrchestrationTask, action: "accept" | "reject") => {
    if (!detail) return;
    setBusy(`review-${task.id}`);
    try {
      const res = await apiClient.reviewOrchestrationTask(detail.id, task.id, action);
      setDetail(res.orchestration);
      toast({ kind: "success", title: action === "accept" ? "Task accepted" : "Task rejected", text: task.title });
    } catch (err) {
      toast({ kind: "error", title: "Could not review task", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const retryTask = async (task: OrchestrationTask) => {
    if (!detail) return;
    setBusy(`retry-${task.id}`);
    try {
      const res = await apiClient.retryOrchestrationTask(detail.id, task.id);
      setDetail(res.orchestration);
      toast({ kind: "success", title: "Task retried", text: task.title });
    } catch (err) {
      toast({ kind: "error", title: "Could not retry task", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const merge = async () => {
    if (!detail) return;
    setBusy("merge");
    try {
      const res = await apiClient.mergeOrchestration(detail.id, { strategy });
      setDetail(res.orchestration);
      toast({ kind: "success", title: "Changes merged", text: `${res.orchestration.integrationNotes.slice(-1)[0] || "Merged into the project"}` });
    } catch (err) {
      toast({ kind: "error", title: "Merge failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const rollback = async () => {
    if (!detail) return;
    setBusy("rollback");
    try {
      const res = await apiClient.rollbackOrchestration(detail.id);
      setDetail(res.orchestration);
      toast({ kind: "success", title: "Merge rolled back", text: "Project restored to the pre-merge snapshot." });
    } catch (err) {
      toast({ kind: "error", title: "Could not roll back", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const cancel = async () => {
    if (!detail) return;
    setBusy("cancel");
    try {
      const res = await apiClient.cancelOrchestration(detail.id);
      setDetail(res.orchestration);
      toast({ kind: "success", title: "Orchestration cancelled" });
    } catch (err) {
      toast({ kind: "error", title: "Could not cancel", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const addTask = () => {
    setCustomTasks((prev) => [...prev, { title: `Task ${prev.length + 1}`, prompt: "", agentId: approvedAgents[0]?.id || "", role: "developer", mode: "agent" }]);
  };

  const ensureBridge = async (task: OrchestrationTask) => {
    if (!detail) return;
    setBusy(`bridge-${task.id}`);
    try {
      const res = await apiClient.ensureOrchestrationBridge(detail.id, task.id);
      setDetail(res.orchestration);
      const updated = res.orchestration.tasks.find((item) => item.id === task.id);
      if (updated?.bridgeTaskId) navigate(`/agent-bridge?project=${encodeURIComponent(res.orchestration.projectId)}&task=${encodeURIComponent(updated.bridgeTaskId)}`);
    } catch (err) {
      toast({ kind: "error", title: "Could not prepare Copy to Agent package", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const removeTask = (index: number) => {
    setCustomTasks((prev) => prev.filter((_, itemIndex) => itemIndex !== index));
  };

  const eligibleTasks = detail?.tasks.filter((task) => task.status === "completed" && (task.reviewStatus === "accepted" || task.reviewStatus === "partial")) || [];
  const active = detail && (detail.status === "queued" || detail.status === "running" || detail.tasks.some((task) => task.status === "queued" || task.status === "running"));

  return (
    <div className="page multi-agent-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">Multi-Agent</h1>
          <p className="page-sub">Split work across isolated copies of a project, review every task diff, then merge accepted files with conflict detection and rollback.</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} className={loading ? "spin" : undefined} /> Refresh
          </button>
        </div>
      </div>

      {approvedAgents.length === 0 && (
        <div className="agent-safety-banner">
          <AlertTriangle size={18} />
          <div>
            No approved external agent yet. Add one in <button className="link-button" onClick={() => navigate("/agents")}>Agent Manager</button>, or use Copy to Agent mode below — it works with any agent and needs no installation.
          </div>
        </div>
      )}

      <div className="v12-two-col">
        <div className="v12-stack">
          <section className="panel v12-section">
            <div className="panel-head">
              <h2 className="panel-title"><Plus size={18} /> New orchestration</h2>
            </div>
            <div className="form-grid">
              <label className="field">
                <span>Project</span>
                <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                  {projects.length === 0 && <option value="">No projects yet</option>}
                  {projects.map((project) => <option key={project.id} value={project.id}>{project.name} · {project.gameSlug}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Title (optional)</span>
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Add three new items" />
              </label>
              <label className="field">
                <span>What should the agents do?</span>
                <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe the change. In auto-split mode MashForge creates inspect/plan, implement, and validate/build tasks." />
              </label>
              <div className="v12-mode-toggle">
                <button className={classNames("btn btn-sm", mode === "auto" ? "btn-primary" : "btn-secondary")} onClick={() => setMode("auto")}>Auto-split (3 tasks)</button>
                <button className={classNames("btn btn-sm", mode === "custom" ? "btn-primary" : "btn-secondary")} onClick={() => setMode("custom")}>Custom tasks</button>
              </div>
              {mode === "auto" && (
                <>
                  <div className="v12-mode-toggle">
                    <button className={classNames("btn btn-sm", autoMode === "agent" ? "btn-primary" : "btn-secondary")} onClick={() => setAutoMode("agent")}>External agent</button>
                    <button className={classNames("btn btn-sm", autoMode === "copy-to-agent" ? "btn-primary" : "btn-secondary")} onClick={() => setAutoMode("copy-to-agent")}>Copy to Agent (no install)</button>
                  </div>
                  {autoMode === "agent" ? (
                    <label className="field">
                      <span>Agent for all three tasks</span>
                      <select value={autoAgentId} onChange={(e) => setAutoAgentId(e.target.value)}>
                        {approvedAgents.length === 0 && <option value="">No approved agents</option>}
                        {approvedAgents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                      </select>
                    </label>
                  ) : (
                    <div className="v12-note">
                      <Bot size={15} />
                      <div>Creates three isolated Copy to Agent packages with Researcher, Developer, and Tester roles. Download each package, run it with any agent, then import the results for review and merge.</div>
                    </div>
                  )}
                </>
              )}
              {mode === "custom" && (
                <div className="v12-task-builder">
                  {customTasks.map((task, index) => (
                    <div className="v12-task-builder-row" key={index}>
                      <div className="form-grid two-col">
                        <label className="field"><span>Task title</span><input value={task.title} onChange={(e) => setCustomTasks((prev) => prev.map((item, i) => (i === index ? { ...item, title: e.target.value } : item)))} /></label>
                        <label className="field">
                          <span>Role</span>
                          <select value={task.role} onChange={(e) => setCustomTasks((prev) => prev.map((item, i) => (i === index ? { ...item, role: e.target.value as AgentRole } : item)))}>
                            {(roles.length > 0 ? roles : [{ id: "researcher", name: "Researcher" }, { id: "designer", name: "Designer" }, { id: "developer", name: "Developer" }, { id: "tester", name: "Tester" }, { id: "reviewer", name: "Reviewer" }] as { id: AgentRole; name: string }[]).map((role) => (
                              <option key={role.id} value={role.id}>{role.name}</option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="form-grid two-col">
                        <label className="field">
                          <span>Execution</span>
                          <select value={task.mode} onChange={(e) => setCustomTasks((prev) => prev.map((item, i) => (i === index ? { ...item, mode: e.target.value as "agent" | "copy-to-agent" } : item)))}>
                            <option value="agent">External agent</option>
                            <option value="copy-to-agent">Copy to Agent (no install)</option>
                          </select>
                        </label>
                        {task.mode === "agent" ? (
                          <label className="field">
                            <span>Agent</span>
                            <select value={task.agentId} onChange={(e) => setCustomTasks((prev) => prev.map((item, i) => (i === index ? { ...item, agentId: e.target.value } : item)))}>
                              {approvedAgents.length === 0 && <option value="">No approved agents</option>}
                              {approvedAgents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                            </select>
                          </label>
                        ) : (
                          <div className="v12-note" style={{ alignSelf: "end" }}><Bot size={15} /><div>Creates a portable package for any agent.</div></div>
                        )}
                      </div>
                      <label className="field"><span>Task prompt</span><textarea rows={2} value={task.prompt} onChange={(e) => setCustomTasks((prev) => prev.map((item, i) => (i === index ? { ...item, prompt: e.target.value } : item)))} placeholder="What should this agent change?" /></label>
                      {customTasks.length > 1 && (
                        <button className="btn btn-ghost btn-sm" onClick={() => removeTask(index)}><Trash2 size={13} /> Remove task</button>
                      )}
                    </div>
                  ))}
                  {customTasks.length < 8 && (
                    <button className="btn btn-secondary btn-sm" onClick={addTask}><Plus size={14} /> Add task</button>
                  )}
                </div>
              )}
              <div className="v12-section-actions">
                <button
                  className="btn btn-primary"
                  onClick={() => void create()}
                  disabled={
                    busy === "create" ||
                    projects.length === 0 ||
                    (mode === "auto"
                      ? autoMode === "agent" && approvedAgents.length === 0
                      : customTasks.filter((task) => task.prompt.trim()).length === 0 ||
                        (customTasks.some((task) => task.prompt.trim() && task.mode === "agent") && approvedAgents.length === 0))
                  }
                >
                  {busy === "create" ? <span className="btn-spinner" /> : <Users size={15} />} Start orchestration
                </button>
              </div>
            </div>
          </section>

          <section className="panel v12-section">
            <div className="panel-head">
              <h2 className="panel-title"><History size={18} /> Orchestrations <span className="pill pill-muted">{orchestrations.length}</span></h2>
            </div>
            {orchestrations.length === 0 ? (
              <div className="muted">No orchestrations yet. Start one above.</div>
            ) : (
              <div className="v12-list">
                {orchestrations.map((orch) => (
                  <button className={classNames("v12-orch-row", selectedId === orch.id && "active")} key={orch.id} onClick={() => setSelectedId(orch.id)}>
                    <div className="v12-row-main">
                      <div className="v12-row-title">{orch.title} <span className={classNames("pill", statusClass(orch.status))}>{orch.status}</span></div>
                      <div className="muted small">{orch.tasks.length} tasks · {timeAgo(orch.createdAt)}</div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="v12-stack">
          {!detail ? (
            <section className="panel v12-section">
              <EmptyState
                icon={<Users size={36} />}
                title="Select an orchestration"
                text="Choose an orchestration on the left to review task diffs, accept or reject work, merge accepted files, and roll back if needed."
              />
            </section>
          ) : (
            <>
              <section className="panel v12-section">
                <div className="panel-head">
                  <h2 className="panel-title"><Users size={18} /> {detail.title} <span className={classNames("pill", statusClass(detail.status))}>{detail.status}</span></h2>
                  <div className="v12-row-actions">
                    {active && <button className="btn btn-secondary btn-sm" onClick={() => void cancel()} disabled={busy !== null}><Square size={13} /> Cancel</button>}
                    {detail.revisionId && <button className="btn btn-secondary btn-sm" onClick={() => void rollback()} disabled={busy !== null}><RotateCcw size={13} /> Roll back merge</button>}
                  </div>
                </div>
                <div className="v12-note"><Bot size={15} /><div>{detail.prompt}</div></div>
                <div className="v12-chip-row" style={{ marginTop: 8 }}>
                  <span className="pill pill-muted">{detail.tasks.length} tasks</span>
                  <span className="pill pill-green">{eligibleTasks.length} accepted</span>
                  {detail.roles && detail.roles.length > 0 && detail.roles.map((role) => <span className="pill pill-blue" key={role}>{role}</span>)}
                  {detail.mergeConflicts.length > 0 && <span className="pill pill-red">{detail.mergeConflicts.length} merge conflicts</span>}
                  {detail.mergedAt && <span className="pill pill-green">merged {timeAgo(detail.mergedAt)}</span>}
                </div>
                {detail.mergeConflicts.length > 0 && (
                  <div className="v12-note v12-note-warn" style={{ marginTop: 8 }}>
                    <AlertTriangle size={15} />
                    <div>
                      Conflicting files: {detail.mergeConflicts.map((conflict) => `${conflict.path} (${conflict.taskTitles.join(" vs ")})`).join("; ")}. Reject one version or merge with last-wins.
                    </div>
                  </div>
                )}
                {detail.integrationNotes.length > 0 && (
                  <div className="v12-list" style={{ marginTop: 8 }}>
                    {detail.integrationNotes.map((note, index) => <div className="muted small" key={index}>· {note}</div>)}
                  </div>
                )}
                <div className="v12-section-actions">
                  <label className="field v12-inline-field">
                    <span>Merge strategy</span>
                    <select value={strategy} onChange={(e) => setStrategy(e.target.value as typeof strategy)}>
                      <option value="fail-on-conflict">Fail on conflict</option>
                      <option value="last-wins">Last wins</option>
                    </select>
                  </label>
                  <button className="btn btn-primary btn-sm" onClick={() => void merge()} disabled={busy !== null || eligibleTasks.length === 0}>
                    {busy === "merge" ? <span className="btn-spinner" /> : <GitMerge size={14} />} Merge accepted files
                  </button>
                </div>
              </section>

              {detail.tasks.map((task) => {
                const diffs = detail.diffs[task.id] || [];
                const canAccept = task.status === "completed" && task.reviewStatus !== "accepted";
                const canReject = task.status === "completed" && task.reviewStatus !== "rejected";
                const canRetry = task.status === "failed" || task.status === "cancelled" || task.status === "rejected";
                const copyMode = task.mode === "copy-to-agent";
                return (
                  <section className="panel v12-section v12-task-card" key={task.id}>
                    <div className="panel-head">
                      <h3 className="panel-title"><Bot size={17} /> {task.title} <span className={classNames("pill", taskStatusClass(task.status))}>{task.status}</span> <span className="pill pill-muted">review: {task.reviewStatus}</span></h3>
                      <div className="v12-row-actions">
                        {copyMode && (
                          <button className="btn btn-primary btn-sm" onClick={() => void ensureBridge(task)} disabled={busy !== null}>
                            <Bot size={13} /> Open Copy to Agent
                          </button>
                        )}
                        {canAccept && <button className="btn btn-primary btn-sm" onClick={() => void reviewTask(task, "accept")} disabled={busy !== null}><CheckCircle2 size={13} /> Accept</button>}
                        {canReject && <button className="btn btn-secondary btn-sm" onClick={() => void reviewTask(task, "reject")} disabled={busy !== null}><XCircle size={13} /> Reject</button>}
                        {canRetry && <button className="btn btn-secondary btn-sm" onClick={() => void retryTask(task)} disabled={busy !== null}><RotateCcw size={13} /> Retry</button>}
                      </div>
                    </div>
                    <div className="v12-chip-row">
                      <span className="pill pill-blue">{task.agentName}</span>
                      {task.role && <span className="pill pill-muted">{task.role}</span>}
                      {copyMode && <span className="pill pill-gold">copy-to-agent</span>}
                      {task.runId && <span className="pill pill-muted">run {task.runId.slice(0, 8)}</span>}
                      {task.filesChanged.length > 0 && <span className="pill pill-muted">{task.filesChanged.length} files changed</span>}
                    </div>
                    {copyMode && task.status !== "completed" && (
                      <div className="v12-note">
                        <Bot size={15} />
                        <div>This task is waiting for a Copy to Agent result. Download the package, run it with any agent, then import the returned files in the Copy to Agent workspace.</div>
                      </div>
                    )}
                    {task.error && <div className="v12-note v12-note-warn"><AlertTriangle size={15} /><div>{task.error}</div></div>}
                    {task.summary && <div className="muted small">{task.summary}</div>}
                    {diffs.length === 0 ? (
                      <div className="muted small">No file changes detected for this task.</div>
                    ) : (
                      <div className="v12-diff-list">
                        {diffs.map((diff) => (
                          <div className="v12-diff-card" key={diff.path}>
                            <div className="v12-diff-head">
                              <span className="mono">{diff.path}</span>
                              <span className={classNames("pill", diff.change === "added" ? "pill-green" : diff.change === "deleted" ? "pill-red" : "pill-gold")}>{diff.change}</span>
                            </div>
                            {diff.binary ? (
                              <div className="muted small">Binary or large file ({diff.sizeBytes ?? 0} bytes).</div>
                            ) : (
                              <div className="v12-diff-body">
                                {diff.base !== null && diff.base !== undefined && (
                                  <div>
                                    <div className="muted small">Before</div>
                                    <pre className="v12-diff-pre">{diff.base.slice(0, 2000)}</pre>
                                  </div>
                                )}
                                {diff.current !== null && diff.current !== undefined && (
                                  <div>
                                    <div className="muted small">After</div>
                                    <pre className="v12-diff-pre">{diff.current.slice(0, 2000)}</pre>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
