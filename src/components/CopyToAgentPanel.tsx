import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ClipboardCheck,
  ClipboardCopy,
  Code2,
  Download,
  FileCode2,
  FileText,
  FlaskConical,
  FolderOpen,
  History,
  LoaderCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Trash2,
  Upload,
  User,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import type {
  AgentBridgeImport,
  AgentBridgeImportFile,
  AgentBridgeMode,
  AgentBridgeState,
  AgentBridgeTask,
  AgentBridgeTaskDetail,
  AgentRole,
  AgentRoleDefinition,
  ModProject,
} from "../../shared/types";
import { apiClient } from "../lib/api";
import { socket } from "../lib/ws";
import { useApp } from "../state/AppContext";
import { classNames, copyText, formatBytes, timeAgo } from "../lib/format";

const ROLE_ICONS: Record<AgentRole, typeof Search> = {
  researcher: Search,
  designer: Code2,
  developer: Wrench,
  tester: FlaskConical,
  reviewer: ShieldAlert,
};

const MODE_LABELS: Record<AgentBridgeMode, string> = {
  complete: "Complete project package",
  "instructions-only": "Instructions + context only",
  selected: "Selected files only",
};

function actionClass(action: AgentBridgeImportFile["action"]): string {
  if (action === "added") return "pill-green";
  if (action === "modified") return "pill-blue";
  if (action === "deleted") return "pill-red";
  if (action === "renamed") return "pill-gold";
  if (action === "conflict") return "pill-red";
  if (action === "unchanged") return "pill-muted";
  return "pill-muted";
}

function statusClass(status: string): string {
  if (status === "accepted" || status === "completed" || status === "passed") return "pill-green";
  if (status === "partial" || status === "preview" || status === "warning") return "pill-gold";
  if (status === "rejected" || status === "failed" || status === "rolled-back") return "pill-red";
  if (status === "imported") return "pill-blue";
  return "pill-muted";
}

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function defaultSelectedFiles(record: AgentBridgeImport): Set<string> {
  const selected = new Set<string>();
  for (const file of record.files) {
    if (!["added", "modified", "deleted", "renamed", "conflict"].includes(file.action)) continue;
    if (file.conflict || file.executable || file.suspicious) continue;
    selected.add(file.path);
  }
  return selected;
}

export function CopyToAgentPanel({ fixedProjectId, initialTaskId }: { fixedProjectId?: string; initialTaskId?: string }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { toast } = useApp();
  const [projects, setProjects] = useState<ModProject[]>([]);
  const [state, setState] = useState<AgentBridgeState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [projectId, setProjectId] = useState(fixedProjectId || "");
  const [selectedTaskId, setSelectedTaskId] = useState(initialTaskId || searchParams.get("task") || "");
  const [taskDetail, setTaskDetail] = useState<AgentBridgeTaskDetail | null>(null);
  const [taskLoading, setTaskLoading] = useState(false);

  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [role, setRole] = useState<AgentRole>("developer");
  const [mode, setMode] = useState<AgentBridgeMode>("complete");
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [includeContext, setIncludeContext] = useState(true);
  const [agentLabel, setAgentLabel] = useState("");
  const [notes, setNotes] = useState("");
  const [fileFilter, setFileFilter] = useState("");

  const [importTab, setImportTab] = useState<"zip" | "report" | "files">("zip");
  const [reportText, setReportText] = useState("");
  const [importRecord, setImportRecord] = useState<AgentBridgeImport | null>(null);
  const [acceptSelection, setAcceptSelection] = useState<Set<string>>(new Set());
  const [acceptRisky, setAcceptRisky] = useState(false);
  const [copied, setCopied] = useState(false);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);

  const roles = state?.roles ?? [];
  const modes = state?.modes ?? [];
  const selectedRole = roles.find((item) => item.id === role) || null;
  const activeProject = projects.find((item) => item.id === (fixedProjectId || projectId)) || null;
  const projectTasks = useMemo(() => {
    const list = state?.tasks ?? [];
    if (fixedProjectId) return list.filter((task) => task.projectId === fixedProjectId);
    return list;
  }, [fixedProjectId, state]);
  const filteredTasks = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return projectTasks;
    return projectTasks.filter((task) => `${task.title} ${task.prompt} ${task.projectName} ${task.role}`.toLowerCase().includes(q));
  }, [fileFilter, projectTasks]);

  const loadProjects = useCallback(async () => {
    if (fixedProjectId) {
      try {
        const res = await apiClient.project(fixedProjectId);
        setProjects(res.project ? [res.project] : []);
        setProjectId(fixedProjectId);
      } catch {
        setProjects([]);
      }
      return;
    }
    try {
      const res = await apiClient.projects();
      setProjects(res.projects || []);
      setProjectId((prev) => prev || res.projects?.[0]?.id || "");
    } catch {
      setProjects([]);
    }
  }, [fixedProjectId]);

  const loadState = useCallback(async () => {
    try {
      const res = await apiClient.agentBridgeState();
      setState(res);
      return res;
    } catch (err) {
      toast({ kind: "error", title: "Could not load Copy to Agent", text: err instanceof Error ? err.message : undefined });
      return null;
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const loadTask = useCallback(
    async (id: string) => {
      if (!id) {
        setTaskDetail(null);
        return;
      }
      setTaskLoading(true);
      try {
        const res = await apiClient.bridgeTask(id);
        setTaskDetail(res.task);
        const latest = res.task.imports[0] || null;
        setImportRecord((prev) => {
          if (prev && prev.taskId === id) {
            return res.task.imports.find((item) => item.id === prev.id) || latest;
          }
          return latest;
        });
        setAcceptSelection((prev) => {
          if (prev.size > 0) return prev;
          return latest && latest.status === "preview" ? defaultSelectedFiles(latest) : new Set();
        });
      } catch (err) {
        toast({ kind: "error", title: "Could not load task", text: err instanceof Error ? err.message : undefined });
      } finally {
        setTaskLoading(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    void loadProjects();
    void loadState();
  }, [loadProjects, loadState]);

  useEffect(() => {
    if (!selectedTaskId) {
      setTaskDetail(null);
      return;
    }
    void loadTask(selectedTaskId);
  }, [loadTask, selectedTaskId]);

  useEffect(() => {
    const off = socket.on<{ type: string; taskId?: string; importId?: string; projectId?: string }>("agent-bridge:update", (event) => {
      void loadState();
      if (selectedTaskId && (!event.taskId || event.taskId === selectedTaskId)) void loadTask(selectedTaskId);
    });
    return off;
  }, [loadState, loadTask, selectedTaskId]);

  useEffect(() => {
    if (!selectedTaskId || fixedProjectId) return;
    const next = new URLSearchParams(searchParams);
    next.set("task", selectedTaskId);
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTaskId, fixedProjectId]);

  useEffect(() => {
    if (!taskDetail) return;
    setImportRecord((prev) => {
      if (!prev) return prev;
      return taskDetail.imports.find((item) => item.id === prev.id) || prev;
    });
  }, [taskDetail]);

  const chooseTask = (id: string) => {
    setSelectedTaskId(id);
    setImportRecord(null);
    setAcceptSelection(new Set());
    setAcceptRisky(false);
    setReportText("");
  };

  const createTask = async () => {
    const pid = fixedProjectId || projectId;
    if (!pid) {
      toast({ kind: "warn", title: "Choose a project first" });
      return;
    }
    if (!prompt.trim()) {
      toast({ kind: "warn", title: "Describe the task for your agent" });
      return;
    }
    if (mode === "selected" && selectedFiles.length === 0) {
      toast({ kind: "warn", title: "Select at least one project file" });
      return;
    }
    setBusy("create");
    try {
      const res = await apiClient.createBridgeTask(pid, {
        title: title.trim() || undefined,
        prompt: prompt.trim(),
        role,
        mode,
        files: mode === "selected" ? selectedFiles : undefined,
        includeContext,
        agentLabel: agentLabel.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      setTitle("");
      setPrompt("");
      setNotes("");
      setSelectedFiles([]);
      await loadState();
      chooseTask(res.task.id);
      toast({ kind: "success", title: "Copy to Agent task created", text: "Download the package, give it to any agent, then import the result here." });
    } catch (err) {
      toast({ kind: "error", title: "Could not create task", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const regenerate = async () => {
    if (!taskDetail) return;
    setBusy("regenerate");
    try {
      const res = await apiClient.regenerateBridgeTask(taskDetail.id);
      setTaskDetail(res.task);
      await loadState();
      toast({ kind: "success", title: "Package regenerated", text: "The package now reflects the current project files." });
    } catch (err) {
      toast({ kind: "error", title: "Could not regenerate", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const removeTask = async () => {
    if (!taskDetail) return;
    if (!window.confirm(`Delete Copy to Agent task "${taskDetail.title}"? Imported changes already accepted into the project stay.`)) return;
    setBusy("delete");
    try {
      await apiClient.deleteBridgeTask(taskDetail.id);
      setSelectedTaskId("");
      setTaskDetail(null);
      setImportRecord(null);
      await loadState();
      toast({ kind: "success", title: "Task deleted" });
    } catch (err) {
      toast({ kind: "error", title: "Could not delete task", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const downloadPackage = async () => {
    if (!taskDetail) return;
    setBusy("download");
    try {
      await apiClient.downloadBridgeTask(taskDetail.id, `${taskDetail.projectSlug}-agent-task.zip`);
      toast({ kind: "success", title: "Package downloaded", text: `${taskDetail.projectSlug}-agent-task.zip` });
    } catch (err) {
      toast({ kind: "error", title: "Download failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const copyInstructions = async () => {
    if (!taskDetail) return;
    const ok = await copyText(taskDetail.instructionsMarkdown);
    setCopied(ok);
    toast({ kind: ok ? "success" : "error", title: ok ? "Instructions copied" : "Could not copy instructions" });
    window.setTimeout(() => setCopied(false), 2000);
  };

  const applyImport = (record: AgentBridgeImport) => {
    setImportRecord(record);
    setAcceptSelection(record.status === "preview" ? defaultSelectedFiles(record) : new Set());
    setAcceptRisky(false);
  };

  const previewZip = async (file: File) => {
    if (!taskDetail) return;
    setBusy("import");
    try {
      const base64 = await fileToBase64(file);
      const res = await apiClient.previewBridgeImport(taskDetail.id, { archiveBase64: base64, fileName: file.name });
      applyImport(res.import);
      await loadTask(taskDetail.id);
      await loadState();
      toast({ kind: "success", title: "Import preview ready", text: `${res.import.files.length} files analyzed. Review before accepting.` });
    } catch (err) {
      toast({ kind: "error", title: "Could not preview import", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
      if (zipInputRef.current) zipInputRef.current.value = "";
    }
  };

  const previewFiles = async (fileList: FileList) => {
    if (!taskDetail || fileList.length === 0) return;
    setBusy("import");
    try {
      const files = await Promise.all(
        Array.from(fileList).map(async (file) => ({
          path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
          base64: await fileToBase64(file),
        })),
      );
      const res = await apiClient.previewBridgeImport(taskDetail.id, { files, fileName: "returned-files" });
      applyImport(res.import);
      await loadTask(taskDetail.id);
      await loadState();
      toast({ kind: "success", title: "Import preview ready", text: `${res.import.files.length} files analyzed.` });
    } catch (err) {
      toast({ kind: "error", title: "Could not preview files", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
      if (filesInputRef.current) filesInputRef.current.value = "";
    }
  };

  const previewReport = async () => {
    if (!taskDetail || !reportText.trim()) return;
    setBusy("import");
    try {
      const res = await apiClient.previewBridgeImport(taskDetail.id, { reportText: reportText.trim() });
      applyImport(res.import);
      await loadTask(taskDetail.id);
      await loadState();
      setReportText("");
      toast({ kind: "success", title: "Report saved as import preview", text: "No project files were changed." });
    } catch (err) {
      toast({ kind: "error", title: "Could not save report", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const acceptImport = async (acceptAll: boolean) => {
    if (!importRecord || !taskDetail) return;
    setBusy("accept");
    try {
      const res = await apiClient.acceptBridgeImport(importRecord.id, {
        acceptAll,
        acceptRisky,
        files: acceptAll ? undefined : Array.from(acceptSelection),
      });
      setImportRecord(res.import);
      await loadTask(taskDetail.id);
      await loadState();
      toast({
        kind: "success",
        title: res.import.status === "partial" ? "Selected files imported" : "Import accepted",
        text: `${res.import.acceptedFiles.length} file${res.import.acceptedFiles.length === 1 ? "" : "s"} applied. You can roll back this import.`,
      });
    } catch (err) {
      toast({ kind: "error", title: "Could not accept import", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const rejectImport = async () => {
    if (!importRecord || !taskDetail) return;
    setBusy("reject");
    try {
      const res = await apiClient.rejectBridgeImport(importRecord.id);
      setImportRecord(res.import);
      await loadTask(taskDetail.id);
      await loadState();
      toast({ kind: "success", title: "Import rejected", text: "No project files were changed." });
    } catch (err) {
      toast({ kind: "error", title: "Could not reject import", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const rollbackImport = async () => {
    if (!importRecord || !taskDetail) return;
    if (!window.confirm("Roll back this import and restore the project snapshot from before it was accepted?")) return;
    setBusy("rollback");
    try {
      const res = await apiClient.rollbackBridgeImport(importRecord.id);
      setImportRecord(res.import);
      await loadTask(taskDetail.id);
      await loadState();
      toast({ kind: "success", title: "Import rolled back", text: "Project files restored to the pre-import snapshot." });
    } catch (err) {
      toast({ kind: "error", title: "Could not roll back import", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const toggleFile = (filePath: string) => {
    setAcceptSelection((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  };

  const toggleSelectedProjectFile = (filePath: string) => {
    setSelectedFiles((prev) => (prev.includes(filePath) ? prev.filter((item) => item !== filePath) : [...prev, filePath]));
  };

  const actionableImportFiles = importRecord?.files.filter((file) => ["added", "modified", "deleted", "renamed", "conflict"].includes(file.action)) ?? [];
  const riskyImportFiles = actionableImportFiles.filter((file) => file.executable || file.suspicious || file.conflict);
  const safeImportFiles = actionableImportFiles.filter((file) => !file.executable && !file.suspicious && !file.conflict);

  return (
    <div className="v13-bridge-layout">
      <div className="v13-stack">
        <section className="panel v13-section">
          <div className="panel-head">
            <h2 className="panel-title">
              <ClipboardCopy size={18} /> New Copy to Agent task
            </h2>
            <span className="pill pill-blue">No agent install needed</span>
          </div>
          <p className="hint" style={{ marginBottom: 10 }}>
            MashForge builds a portable package with instructions, project context, and project files. Give it to any coding agent — Codex, Claude Code,
            OpenCode, Aider, Cursor, a local model, or a chat assistant — then import the returned files here for review.
          </p>
          {!fixedProjectId && (
            <label className="field">
              <span>Project</span>
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                {projects.length === 0 && <option value="">No projects yet</option>}
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name} · {project.gameSlug}
                  </option>
                ))}
              </select>
            </label>
          )}
          {fixedProjectId && activeProject && (
            <div className="v13-note">
              <FolderOpen size={15} />
              <div>
                <strong>{activeProject.name}</strong> · {activeProject.adapterId} · v{activeProject.version}
              </div>
            </div>
          )}
          <div className="v13-role-grid">
            {roles.map((item) => {
              const Icon = ROLE_ICONS[item.id] || Bot;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={classNames("v13-role-card", role === item.id && "active")}
                  onClick={() => setRole(item.id)}
                >
                  <span className="v13-role-icon">
                    <Icon size={16} />
                  </span>
                  <span>
                    <strong>{item.name}</strong>
                    <small>{item.description}</small>
                  </span>
                </button>
              );
            })}
          </div>
          {selectedRole && (
            <div className="v13-role-detail">
              <div>
                <span className="muted small">Focus</span>
                <div className="v12-chip-row">{selectedRole.focus.map((item) => <span className="pill pill-muted" key={item}>{item}</span>)}</div>
              </div>
              <div>
                <span className="muted small">Deliverables</span>
                <div className="v12-chip-row">{selectedRole.deliverables.map((item) => <span className="pill pill-blue" key={item}>{item}</span>)}</div>
              </div>
            </div>
          )}
          <div className="form-grid two-col">
            <label className="field">
              <span>Task title (optional)</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={selectedRole?.defaultTaskTitle || "Task title"} />
            </label>
            <label className="field">
              <span>Agent label (optional)</span>
              <input value={agentLabel} onChange={(e) => setAgentLabel(e.target.value)} placeholder="e.g. Codex CLI, local Qwen, Claude Code" />
            </label>
          </div>
          <label className="field">
            <span>What should the agent do?</span>
            <textarea
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={selectedRole?.defaultPrompt || "Describe the change, constraints, and what to return."}
            />
          </label>
          <div className="field">
            <span>Package mode</span>
            <div className="v13-mode-grid">
              {modes.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={classNames("v13-mode-card", mode === item.id && "active")}
                  onClick={() => setMode(item.id)}
                >
                  <strong>{item.name}</strong>
                  <small>{item.description}</small>
                </button>
              ))}
            </div>
          </div>
          {mode === "selected" && activeProject && (
            <div className="v13-file-picker">
              <div className="row-between">
                <strong style={{ fontSize: 12.5 }}>Select files to include ({selectedFiles.length} selected)</strong>
                <button className="btn btn-ghost btn-sm" onClick={() => setSelectedFiles(activeProject.files.map((file) => file.path))}>
                  Select all
                </button>
              </div>
              <div className="v13-file-picker-list">
                {activeProject.files.map((file) => (
                  <label key={file.path} className="checkbox-row">
                    <input type="checkbox" checked={selectedFiles.includes(file.path)} onChange={() => toggleSelectedProjectFile(file.path)} />
                    <span className="mono small">{file.path}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="form-grid two-col">
            <label className="field">
              <span>Notes for the agent (optional)</span>
              <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Constraints, files to avoid, test commands…" />
            </label>
            <label className="checkbox-row" style={{ alignSelf: "end", paddingBottom: 8 }}>
              <input type="checkbox" checked={includeContext} onChange={(e) => setIncludeContext(e.target.checked)} />
              <span>Include project context (manifest, file list, adapter notes)</span>
            </label>
          </div>
          <div className="v12-section-actions">
            <button className="btn btn-primary" onClick={() => void createTask()} disabled={busy !== null || !prompt.trim() || (mode === "selected" && selectedFiles.length === 0)}>
              {busy === "create" ? <span className="btn-spinner" /> : <Send size={15} />} Create package
            </button>
          </div>
        </section>

        <section className="panel v13-section">
          <div className="panel-head">
            <h2 className="panel-title">
              <History size={18} /> Tasks <span className="pill pill-muted">{filteredTasks.length}</span>
            </h2>
            <div className="input-wrap" style={{ width: 180 }}>
              <Search size={14} />
              <input value={fileFilter} onChange={(e) => setFileFilter(e.target.value)} placeholder="Filter tasks…" aria-label="Filter tasks" />
            </div>
          </div>
          {loading ? (
            <div className="muted">Loading tasks…</div>
          ) : filteredTasks.length === 0 ? (
            <div className="muted">No Copy to Agent tasks yet. Create one above to get a portable package for any agent.</div>
          ) : (
            <div className="v12-list">
              {filteredTasks.map((task) => (
                <button
                  key={task.id}
                  className={classNames("v13-task-row", selectedTaskId === task.id && "active")}
                  onClick={() => chooseTask(task.id)}
                >
                  <div className="v12-row-main">
                    <div className="v12-row-title">
                      {task.title} <span className={classNames("pill", statusClass(task.status))}>{task.status}</span>
                    </div>
                    <div className="muted small">
                      {task.projectName} · {task.role} · {MODE_LABELS[task.mode]} · {timeAgo(task.createdAt)}
                    </div>
                  </div>
                  <span className="pill pill-muted">{task.mode}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="v13-stack">
        {!selectedTaskId ? (
          <section className="panel v13-section">
            <div className="v13-empty">
              <ClipboardCopy size={34} />
              <h3>Select or create a task</h3>
              <p className="muted">
                Each task produces a zip with START-HERE.md, TASK.md, AGENTS.md, PROJECT-CONTEXT.md, RETURN-CHECKLIST.md, a machine-readable task manifest,
                and the project files. The agent does not need MashForge, an account, a plugin, MCP, or any special tool.
              </p>
            </div>
          </section>
        ) : taskLoading && !taskDetail ? (
          <section className="panel v13-section">
            <div className="muted"><LoaderCircle size={16} className="spin" /> Loading task…</div>
          </section>
        ) : taskDetail ? (
          <>
            <section className="panel v13-section">
              <div className="panel-head">
                <h2 className="panel-title">
                  <FileText size={18} /> {taskDetail.title}
                  <span className={classNames("pill", statusClass(taskDetail.status))}>{taskDetail.status}</span>
                </h2>
                <div className="v12-row-actions">
                  <button className="btn btn-primary btn-sm" onClick={() => void downloadPackage()} disabled={busy !== null}>
                    {busy === "download" ? <span className="btn-spinner" /> : <Download size={14} />} Download package
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => void copyInstructions()} disabled={busy !== null}>
                    {copied ? <ClipboardCheck size={14} /> : <ClipboardCopy size={14} />} {copied ? "Copied" : "Copy instructions"}
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => void regenerate()} disabled={busy !== null}>
                    <RefreshCw size={14} /> Regenerate
                  </button>
                  <button className="btn btn-ghost btn-sm btn-icon" onClick={() => void removeTask()} title="Delete task" aria-label="Delete task">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              <div className="v12-chip-row">
                <span className="pill pill-blue">{taskDetail.role}</span>
                <span className="pill pill-muted">{MODE_LABELS[taskDetail.mode]}</span>
                <span className="pill pill-muted">{taskDetail.projectName}</span>
                {taskDetail.agentLabel && <span className="pill pill-gold">{taskDetail.agentLabel}</span>}
                {taskDetail.orchestrationId && <span className="pill pill-green">orchestration task</span>}
                <span className="muted small">created {timeAgo(taskDetail.createdAt)}</span>
                {taskDetail.regeneratedAt && <span className="muted small">· regenerated {timeAgo(taskDetail.regeneratedAt)}</span>}
              </div>
              <div className="v13-note" style={{ marginTop: 8 }}>
                <Bot size={15} />
                <div>{taskDetail.prompt}</div>
              </div>
              {taskDetail.notes && <div className="muted small" style={{ marginTop: 6 }}>Notes: {taskDetail.notes}</div>}
              <div className="v13-package-grid">
                <div>
                  <div className="muted small" style={{ marginBottom: 4 }}>Package files ({taskDetail.packageFiles.length})</div>
                  <div className="v13-package-list">
                    {taskDetail.packageFiles.map((file) => (
                      <div className="v13-package-row" key={file.path}>
                        <span className="mono small">{file.path}</span>
                        <span className="v12-chip-row">
                          {file.executable && <span className="pill pill-gold">executable/script</span>}
                          {file.suspicious && <span className="pill pill-red">flagged</span>}
                          <span className="muted small">{formatBytes(file.sizeBytes)}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="muted small" style={{ marginBottom: 4 }}>Instructions preview</div>
                  <pre className="v13-instructions">{taskDetail.instructionsMarkdown.slice(0, 6000)}</pre>
                </div>
              </div>
            </section>

            <section className="panel v13-section">
              <div className="panel-head">
                <h2 className="panel-title">
                  <Upload size={18} /> Import agent result
                </h2>
                <span className="muted small">Preview first — nothing is written until you accept</span>
              </div>
              <div className="v13-import-tabs">
                <button className={classNames("btn btn-sm", importTab === "zip" ? "btn-primary" : "btn-secondary")} onClick={() => setImportTab("zip")}>
                  <Download size={13} /> Returned zip
                </button>
                <button className={classNames("btn btn-sm", importTab === "report" ? "btn-primary" : "btn-secondary")} onClick={() => setImportTab("report")}>
                  <FileText size={13} /> Paste report
                </button>
                <button className={classNames("btn btn-sm", importTab === "files" ? "btn-primary" : "btn-secondary")} onClick={() => setImportTab("files")}>
                  <FileCode2 size={13} /> Returned files
                </button>
              </div>
              {importTab === "zip" && (
                <div className="v13-import-box">
                  <p className="muted small">
                    Upload the zip your agent returned. Files under <code>project/</code> are compared with the task baseline; <code>AGENT-REPORT.md</code> and{" "}
                    <code>mashforge-result.json</code> at the root are read as the report.
                  </p>
                  <input
                    ref={zipInputRef}
                    type="file"
                    accept=".zip,application/zip"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void previewZip(file);
                    }}
                    disabled={busy !== null}
                  />
                </div>
              )}
              {importTab === "report" && (
                <div className="v13-import-box">
                  <p className="muted small">Paste the agent's report or chat response. This records a report-only import preview and does not modify project files.</p>
                  <textarea
                    rows={5}
                    value={reportText}
                    onChange={(e) => setReportText(e.target.value)}
                    placeholder="Paste AGENT-REPORT.md or the agent's summary…"
                  />
                  <button className="btn btn-secondary btn-sm" onClick={() => void previewReport()} disabled={busy !== null || !reportText.trim()}>
                    <FileText size={14} /> Save report preview
                  </button>
                </div>
              )}
              {importTab === "files" && (
                <div className="v13-import-box">
                  <p className="muted small">
                    Select returned files. Keep the <code>project/</code> prefix (for example <code>project/package/pack.mcmeta</code>) so MashForge can map them
                    back to the project.
                  </p>
                  <input
                    ref={filesInputRef}
                    type="file"
                    multiple
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) void previewFiles(e.target.files);
                    }}
                    disabled={busy !== null}
                  />
                </div>
              )}
              {busy === "import" && <div className="muted small" style={{ marginTop: 8 }}><LoaderCircle size={14} className="spin" /> Analyzing returned files…</div>}

              {importRecord && (
                <div className="v13-import-preview">
                  <div className="panel-head">
                    <h3 className="panel-title">
                      <ShieldAlert size={17} /> Import preview
                      <span className={classNames("pill", statusClass(importRecord.status))}>{importRecord.status}</span>
                    </h3>
                    <span className="muted small">{importRecord.sourceName} · {timeAgo(importRecord.createdAt)}</span>
                  </div>
                  {importRecord.summary && <div className="v13-note"><Bot size={15} /><div><strong>Agent summary:</strong> {importRecord.summary}</div></div>}
                  {importRecord.errors.length > 0 && (
                    <div className="v13-alert danger">
                      <XCircle size={16} />
                      <div>
                        <strong>Import has errors and cannot be accepted.</strong>
                        {importRecord.errors.map((error) => <div key={error}>{error}</div>)}
                      </div>
                    </div>
                  )}
                  {importRecord.warnings.length > 0 && (
                    <div className="v13-alert warn">
                      <AlertTriangle size={16} />
                      <div>
                        {importRecord.warnings.map((warning) => <div key={warning}>{warning}</div>)}
                      </div>
                    </div>
                  )}
                  {importRecord.missingOutputs.length > 0 && (
                    <details className="v13-details">
                      <summary>{importRecord.missingOutputs.length} baseline file{importRecord.missingOutputs.length === 1 ? "" : "s"} not returned (unchanged in project)</summary>
                      <div className="v12-chip-row" style={{ marginTop: 6 }}>
                        {importRecord.missingOutputs.map((item) => <span className="pill pill-muted" key={item}>{item}</span>)}
                      </div>
                    </details>
                  )}
                  {importRecord.reportText && (
                    <details className="v13-details" open={importRecord.files.length === 0}>
                      <summary>Agent report</summary>
                      <pre className="v13-instructions" style={{ maxHeight: 220 }}>{importRecord.reportText}</pre>
                    </details>
                  )}
                  {importRecord.files.length > 0 && (
                    <div className="v13-import-files">
                      {importRecord.files.map((file) => {
                        const actionable = ["added", "modified", "deleted", "renamed", "conflict"].includes(file.action);
                        const selectable = importRecord.status === "preview" && actionable;
                        return (
                          <div className={classNames("v13-import-file", file.conflict && "conflict", (file.executable || file.suspicious) && "risky")} key={file.path}>
                            <div className="v13-import-file-head">
                              {selectable ? (
                                <input
                                  type="checkbox"
                                  checked={acceptSelection.has(file.path)}
                                  onChange={() => toggleFile(file.path)}
                                  aria-label={`Select ${file.path}`}
                                />
                              ) : (
                                <span className="v13-import-decision">{file.decision === "accepted" ? <CheckCircle2 size={14} /> : file.decision === "rejected" ? <XCircle size={14} /> : null}</span>
                              )}
                              <span className="mono small grow">{file.path}</span>
                              <span className={classNames("pill", actionClass(file.action))}>{file.action}</span>
                              {file.conflict && <span className="pill pill-red">conflict</span>}
                              {file.executable && <span className="pill pill-gold">executable/script</span>}
                              {file.suspicious && <span className="pill pill-red">suspicious</span>}
                              <span className="muted small">{formatBytes(file.sizeBytes)}</span>
                            </div>
                            {file.originalPath && <div className="muted small">Renamed from {file.originalPath}</div>}
                            {file.note && <div className="muted small">{file.note}</div>}
                            {file.suspiciousReasons.length > 0 && (
                              <div className="v13-suspicious-list">
                                {file.suspiciousReasons.map((reason) => <span key={reason}>{reason}</span>)}
                              </div>
                            )}
                            {file.preview && <pre className="v13-preview">{file.preview.slice(0, 1200)}</pre>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {importRecord.status === "preview" && (
                    <div className="v13-accept-bar">
                      <label className="checkbox-row">
                        <input type="checkbox" checked={acceptRisky} onChange={(e) => setAcceptRisky(e.target.checked)} />
                        <span>Allow executable, suspicious, or conflicting files I explicitly selected</span>
                      </label>
                      <div className="v12-row-actions">
                        <button className="btn btn-primary btn-sm" onClick={() => void acceptImport(false)} disabled={busy !== null || acceptSelection.size === 0}>
                          {busy === "accept" ? <span className="btn-spinner" /> : <CheckCircle2 size={14} />} Accept selected ({acceptSelection.size})
                        </button>
                        <button className="btn btn-secondary btn-sm" onClick={() => void acceptImport(true)} disabled={busy !== null || safeImportFiles.length === 0}>
                          Accept all safe ({safeImportFiles.length})
                        </button>
                        <button className="btn btn-danger btn-sm" onClick={() => void rejectImport()} disabled={busy !== null}>
                          <XCircle size={14} /> Reject import
                        </button>
                      </div>
                      {riskyImportFiles.length > 0 && (
                        <div className="muted small">
                          {riskyImportFiles.length} file{riskyImportFiles.length === 1 ? "" : "s"} flagged as executable, suspicious, or conflicting. They are never executed and are not selected by default.
                        </div>
                      )}
                    </div>
                  )}
                  {(importRecord.status === "accepted" || importRecord.status === "partial") && (
                    <div className="v13-accept-bar">
                      <div className="muted small">
                        Accepted {importRecord.acceptedFiles.length} file{importRecord.acceptedFiles.length === 1 ? "" : "s"}
                        {importRecord.rejectedFiles.length > 0 ? ` · rejected ${importRecord.rejectedFiles.length}` : ""}
                        {importRecord.revisionId ? ` · snapshot ${importRecord.revisionId.slice(0, 8)}` : ""}
                      </div>
                      <div className="v12-row-actions">
                        <button className="btn btn-secondary btn-sm" onClick={() => void rollbackImport()} disabled={busy !== null}>
                          {busy === "rollback" ? <span className="btn-spinner" /> : <RotateCcw size={14} />} Roll back import
                        </button>
                        <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/projects/${taskDetail.projectId}`)}>
                          <FolderOpen size={14} /> Open project
                        </button>
                      </div>
                    </div>
                  )}
                  {importRecord.status === "rolled-back" && (
                    <div className="v13-note">
                      <RotateCcw size={15} />
                      <div>This import was rolled back{importRecord.rolledBackAt ? ` ${timeAgo(importRecord.rolledBackAt)}` : ""}. Project files match the pre-import snapshot.</div>
                    </div>
                  )}
                </div>
              )}

              {taskDetail.imports.length > 0 && (
                <details className="v13-details" style={{ marginTop: 10 }}>
                  <summary>Import history ({taskDetail.imports.length})</summary>
                  <div className="v12-list" style={{ marginTop: 8 }}>
                    {taskDetail.imports.map((item) => (
                      <button
                        key={item.id}
                        className={classNames("v13-import-history-row", importRecord?.id === item.id && "active")}
                        onClick={() => applyImport(item)}
                      >
                        <span className="grow">
                          <strong>{item.sourceName}</strong> <span className={classNames("pill", statusClass(item.status))}>{item.status}</span>
                          <span className="muted small"> · {timeAgo(item.createdAt)} · {item.files.length} files</span>
                        </span>
                        <span className="muted small">{item.acceptedFiles.length} accepted</span>
                      </button>
                    ))}
                  </div>
                </details>
              )}
            </section>
          </>
        ) : (
          <section className="panel v13-section">
            <div className="muted">Task not found. Choose another task or create a new one.</div>
          </section>
        )}
      </div>
    </div>
  );
}
