import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Bot,
  CheckCircle2,
  ClipboardCopy,
  Download,
  FileCode2,
  FolderOpen,
  Hammer,
  History,
  LoaderCircle,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Save,
  ShieldCheck,
  Square,
  Trash2,
  UploadCloud,
  Users,
  Wrench,
  XCircle,
} from "lucide-react";
import type {
  AdapterCompatibility,
  AgentManagerState,
  AgentRole,
  AgentRoleDefinition,
  AgentRun,
  AIProviderConfig,
  AISettings,
  ExternalAgentConfig,
  LaunchResult,
  ModBuildResult,
  ModInstallRecord,
  ModProject,
  ModValidationResult,
} from "../../shared/types";
import { apiClient, getSessionToken } from "../lib/api";
import { socket } from "../lib/ws";
import { useApp } from "../state/AppContext";
import { classNames, formatBytes, timeAgo } from "../lib/format";
import { CollabPanel } from "../components/CollabPanel";
import { CopyToAgentPanel } from "../components/CopyToAgentPanel";
import { VerificationPanel } from "../components/VerificationPanel";
import { Modal } from "../components/Modal";

type Tab = "files" | "agent" | "copy" | "verify" | "history" | "install" | "collab";

const ROLE_OPTIONS: { id: AgentRole; label: string }[] = [
  { id: "researcher", label: "Researcher" },
  { id: "designer", label: "Designer" },
  { id: "developer", label: "Developer" },
  { id: "tester", label: "Tester" },
  { id: "reviewer", label: "Reviewer" },
];

export function Project() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { toast, profile } = useApp();
  const [project, setProject] = useState<ModProject | null>(null);
  const [install, setInstall] = useState<ModInstallRecord | null>(null);
  const [compat, setCompat] = useState<AdapterCompatibility | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("files");
  const isOwner = !project || project.profileId === profile?.id;
  const effectiveTab: Tab = isOwner ? tab : "collab";
  const [busy, setBusy] = useState<string | null>(null);

  const [selectedPath, setSelectedPath] = useState<string>("");
  const [fileContent, setFileContent] = useState("");
  const [originalContent, setOriginalContent] = useState("");
  const [fileLoading, setFileLoading] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [showNewFile, setShowNewFile] = useState(false);

  const [validation, setValidation] = useState<ModValidationResult | null>(null);
  const [buildResult, setBuildResult] = useState<ModBuildResult | null>(null);
  const [launchResult, setLaunchResult] = useState<LaunchResult | null>(null);

  const [providers, setProviders] = useState<AIProviderConfig[]>([]);
  const [aiSettings, setAiSettings] = useState<AISettings | null>(null);
  const [providerId, setProviderId] = useState("");
  const [agentState, setAgentState] = useState<AgentManagerState | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState("builtin");
  const [prompt, setPrompt] = useState("");
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [activeRun, setActiveRun] = useState<AgentRun | null>(null);
  const [startingRun, setStartingRun] = useState(false);
  const [runRole, setRunRole] = useState<AgentRole>("developer");
  const [roles, setRoles] = useState<AgentRoleDefinition[]>([]);
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [savingMetadata, setSavingMetadata] = useState(false);
  const [metadataForm, setMetadataForm] = useState({
    name: "",
    description: "",
    version: "",
    changelog: "",
    tags: "",
    gameVersion: "",
    loader: "",
    license: "",
    sourceUrl: "",
    compatibility: "",
    dependencies: "",
    reproducible: true,
  });
  const activeRunRef = useRef<AgentRun | null>(null);

  useEffect(() => {
    activeRunRef.current = activeRun;
  }, [activeRun]);

  const refresh = useCallback(async () => {
    if (!id) return;
    try {
      const res = await apiClient.project(id);
      setProject(res.project);
      setInstall(res.install);
      const [compatRes, runsRes] = await Promise.all([
        apiClient.adapterCompatibility(res.project.gameSlug, res.project.id).catch(() => null),
        apiClient.agentRuns(res.project.id).catch(() => ({ runs: [] })),
      ]);
      if (compatRes) setCompat(compatRes.compatibility);
      setRuns(runsRes.runs || []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load project");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    apiClient
      .aiProviders()
      .then((res) => {
        setProviders(res.providers || []);
        setAiSettings(res.settings);
        const preferred = res.settings?.defaultProviderId || res.providers?.find((p) => p.enabled)?.id || "";
        setProviderId((prev) => prev || preferred);
        if (res.settings?.defaultRole) setRunRole(res.settings.defaultRole);
      })
      .catch(() => undefined);
    apiClient
      .agentBridgeRoles()
      .then((res) => setRoles(res.roles || []))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!id) return;
    apiClient
      .agents()
      .then((res) => {
        setAgentState(res);
        const assigned = res.assignments[id] || res.defaultAgentId || "builtin";
        setSelectedAgentId((prev) => (prev === "builtin" ? assigned : prev));
      })
      .catch(() => undefined);
  }, [id]);

  useEffect(() => {
    const off = socket.on<{ run: AgentRun }>("agent:update", ({ run }) => {
      if (run.projectId !== id) return;
      setRuns((prev) => [run, ...prev.filter((item) => item.id !== run.id)]);
      if (activeRunRef.current?.id === run.id) {
        setActiveRun(run);
        if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
          void refresh();
        }
      }
    });
    return off;
  }, [id, refresh]);

  useEffect(() => {
    if (!activeRun || (activeRun.status !== "queued" && activeRun.status !== "running")) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await apiClient.agentRun(activeRun.id);
        setActiveRun(res.run);
        setRuns((prev) => [res.run, ...prev.filter((item) => item.id !== res.run.id)]);
        if (res.run.status !== "queued" && res.run.status !== "running") void refresh();
      } catch {
        /* ignore polling errors */
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeRun, refresh]);

  const openFile = useCallback(
    async (filePath: string) => {
      if (!project) return;
      if (filePath !== selectedPath && fileContent !== originalContent) {
        if (!window.confirm("You have unsaved edits in the current file. Discard changes?")) return;
      }
      setFileLoading(true);
      try {
        const res = await apiClient.projectFile(project.id, filePath);
        setSelectedPath(filePath);
        setFileContent(res.content);
        setOriginalContent(res.content);
      } catch (err) {
        toast({ kind: "error", title: "Could not open file", text: err instanceof Error ? err.message : undefined });
      } finally {
        setFileLoading(false);
      }
    },
    [fileContent, originalContent, project, selectedPath, toast],
  );

  const saveFile = async () => {
    if (!project || !selectedPath) return;
    setBusy("save");
    try {
      const res = await apiClient.saveProjectFile(project.id, selectedPath, fileContent);
      setProject(res.project);
      setOriginalContent(fileContent);
      toast({ kind: "success", title: "File saved", text: selectedPath });
    } catch (err) {
      toast({ kind: "error", title: "Could not save file", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const createFile = async () => {
    if (!project || !newFileName.trim()) return;
    const rel = newFileName.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!rel) return;
    setBusy("new-file");
    try {
      const res = await apiClient.saveProjectFile(project.id, rel, "");
      setProject(res.project);
      setShowNewFile(false);
      setNewFileName("");
      await openFile(rel);
      toast({ kind: "success", title: "File created", text: rel });
    } catch (err) {
      toast({ kind: "error", title: "Could not create file", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const deleteFile = async (filePath: string) => {
    if (!project) return;
    if (!window.confirm(`Delete ${filePath} from this project?`)) return;
    setBusy("delete-file");
    try {
      const res = await apiClient.deleteProjectFile(project.id, filePath);
      setProject(res.project);
      if (selectedPath === filePath) {
        setSelectedPath("");
        setFileContent("");
        setOriginalContent("");
      }
      toast({ kind: "success", title: "File deleted", text: filePath });
    } catch (err) {
      toast({ kind: "error", title: "Could not delete file", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const runAction = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    try {
      await fn();
    } catch (err) {
      toast({ kind: "error", title: `${name} failed`, text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const validate = () =>
    runAction("Validate", async () => {
      if (!project) return;
      const res = await apiClient.validateProject(project.id);
      setValidation(res);
      toast({
        kind: res.ok ? "success" : "error",
        title: res.ok ? "Validation passed" : "Validation failed",
        text: res.errors[0] || res.warnings[0] || "Project is ready.",
      });
      await refresh();
    });

  const build = () =>
    runAction("Build", async () => {
      if (!project) return;
      const res = await apiClient.buildProject(project.id);
      setBuildResult(res);
      toast({ kind: res.ok ? "success" : "error", title: res.ok ? "Build succeeded" : "Build failed", text: res.log.slice(0, 200) });
      await refresh();
    });

  const installProject = () =>
    runAction("Install", async () => {
      if (!project) return;
      const res = await apiClient.installProject(project.id);
      setInstall(res.install);
      toast({ kind: "success", title: "Installed", text: res.install.targetDir });
      await refresh();
    });

  const uninstallProject = () =>
    runAction("Uninstall", async () => {
      if (!project) return;
      await apiClient.uninstallProject(project.id);
      setInstall(null);
      toast({ kind: "success", title: "Uninstalled", text: "Backups restored and mod files removed." });
      await refresh();
    });

  const toggleEnabled = () =>
    runAction(install?.status === "disabled" ? "Enable" : "Disable", async () => {
      if (!project || !install) return;
      if (install.status === "disabled") await apiClient.enableProject(project.id);
      else await apiClient.disableProject(project.id);
      await refresh();
    });

  const launch = () =>
    runAction("Launch", async () => {
      if (!project) return;
      const res = await apiClient.launchProject(project.id);
      setLaunchResult(res.launch);
      toast({
        kind: res.launch.ok ? "success" : "error",
        title: res.launch.ok ? "Game launched" : "Launch failed",
        text: res.launch.message,
      });
      await refresh();
    });

  const publish = () =>
    runAction("Publish", async () => {
      if (!project) return;
      const res = await apiClient.publishProject(project.id);
      setProject(res.project);
      toast({ kind: "success", title: "Published", text: `${res.mashup.title} is live in Discover.` });
      await refresh();
    });

  const deleteProject = () =>
    runAction("Delete", async () => {
      if (!project) return;
      if (!window.confirm(`Delete project ${project.name} and its files?`)) return;
      await apiClient.deleteProject(project.id);
      navigate("/create");
    });

  const exportProject = async () => {
    if (!project) return;
    try {
      const token = getSessionToken();
      const res = await fetch(apiClient.projectExportUrl(project.id), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${project.slug}.mashforge.zip`;
      a.click();
      URL.revokeObjectURL(url);
      toast({ kind: "success", title: "Project exported", text: `${project.slug}.mashforge.zip` });
    } catch (err) {
      toast({ kind: "error", title: "Export failed", text: err instanceof Error ? err.message : undefined });
    }
  };

  const openMetadata = () => {
    if (!project) return;
    setMetadataForm({
      name: project.name,
      description: project.description,
      version: project.version,
      changelog: project.changelog || "",
      tags: (project.tags || []).join(", "),
      gameVersion: project.gameVersion || "",
      loader: project.loader || "",
      license: project.license || "",
      sourceUrl: project.sourceUrl || "",
      compatibility: (project.compatibility || []).join("\n"),
      dependencies: (project.manifest.dependencies || [])
        .map((dep) => [dep.id, dep.name || "", dep.version || "", dep.optional ? "optional" : ""].join(" | "))
        .join("\n"),
      reproducible: project.buildConfig?.reproducible !== false,
    });
    setMetadataOpen(true);
  };

  const saveMetadata = async () => {
    if (!project) return;
    setSavingMetadata(true);
    try {
      const dependencies = metadataForm.dependencies
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [id, name, version, optional] = line.split("|").map((part) => part.trim());
          return { id, name: name || undefined, version: version || null, optional: /^optional$|^true$|^yes$/i.test(optional || "") };
        })
        .filter((dep) => dep.id);
      const res = await apiClient.updateProject(project.id, {
        name: metadataForm.name.trim(),
        description: metadataForm.description.trim(),
        version: metadataForm.version.trim(),
        changelog: metadataForm.changelog,
        tags: metadataForm.tags.split(",").map((tag) => tag.trim()).filter(Boolean),
        gameVersion: metadataForm.gameVersion.trim() || null,
        loader: metadataForm.loader.trim() || null,
        license: metadataForm.license.trim() || null,
        sourceUrl: metadataForm.sourceUrl.trim() || null,
        compatibility: metadataForm.compatibility.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
        buildConfig: { reproducible: metadataForm.reproducible },
        dependencies,
      });
      setProject(res.project);
      setMetadataOpen(false);
      toast({ kind: "success", title: "Project details saved", text: "Manifest and lifecycle history updated." });
      await refresh();
    } catch (err) {
      toast({ kind: "error", title: "Could not save details", text: err instanceof Error ? err.message : undefined });
    } finally {
      setSavingMetadata(false);
    }
  };

  const startRun = async () => {
    if (!project || !prompt.trim()) return;
    setStartingRun(true);
    try {
      const res = await apiClient.startAgentRun(project.id, {
        prompt: prompt.trim(),
        providerId: selectedAgentId === "builtin" ? providerId || undefined : undefined,
        agentId: selectedAgentId,
        role: runRole,
      });
      setActiveRun(res.run);
      setRuns((prev) => [res.run, ...prev.filter((item) => item.id !== res.run.id)]);
      setPrompt("");
      toast({ kind: "info", title: "Agent started", text: `${res.run.providerName} · ${res.run.model}` });
    } catch (err) {
      toast({ kind: "error", title: "Could not start agent", text: err instanceof Error ? err.message : undefined });
    } finally {
      setStartingRun(false);
    }
  };

  const chooseAgent = async (agentId: string) => {
    setSelectedAgentId(agentId);
    if (!project) return;
    try {
      await apiClient.assignAgent(project.id, agentId);
      setAgentState((prev) => (prev ? { ...prev, assignments: { ...prev.assignments, [project.id]: agentId } } : prev));
    } catch {
      // assignment is best-effort; the run still uses the selected agent
    }
  };

  const reviewRun = async (action: "accept" | "reject") => {
    if (!activeRun) return;
    setBusy(action === "accept" ? "Accept" : "Reject");
    try {
      const res = await apiClient.reviewAgentRun(activeRun.id, action);
      setActiveRun(res.run);
      setRuns((prev) => [res.run, ...prev.filter((item) => item.id !== res.run.id)]);
      toast({ kind: "success", title: action === "accept" ? "Changes accepted" : "Changes rejected and rolled back" });
      await refresh();
      if (action === "reject" && selectedPath) await openFile(selectedPath);
    } catch (err) {
      toast({ kind: "error", title: "Could not review run", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const cancelRun = async () => {
    if (!activeRun) return;
    try {
      const res = await apiClient.cancelAgentRun(activeRun.id);
      setActiveRun(res.run);
      setRuns((prev) => [res.run, ...prev.filter((item) => item.id !== res.run.id)]);
    } catch (err) {
      toast({ kind: "error", title: "Could not cancel", text: err instanceof Error ? err.message : undefined });
    }
  };

  const rollback = (revisionId: string) =>
    runAction("Rollback", async () => {
      if (!project) return;
      const res = await apiClient.rollbackProject(project.id, revisionId);
      setProject(res.project);
      toast({ kind: "success", title: "Rolled back", text: "Project files restored from history." });
      await refresh();
      if (selectedPath) await openFile(selectedPath);
    });

  const dirty = fileContent !== originalContent;
  const selectedFile = useMemo(() => project?.files.find((file) => file.path === selectedPath), [project, selectedPath]);
  const adapterLabel = project?.adapterId || "";
  const selectedAgent = agentState?.agents.find((agent) => agent.id === selectedAgentId) ?? null;
  const selectedBuiltin = selectedAgentId === "builtin";
  const selectedAgentReady = selectedBuiltin
    ? providers.length > 0
    : Boolean(
        selectedAgent &&
          selectedAgent.enabled &&
          selectedAgent.approved &&
          selectedAgent.permissions.fileAccess &&
          (!(selectedAgent.capabilities?.shell ?? true) || selectedAgent.permissions.shell),
      );
  const runActive = activeRun !== null && (activeRun.status === "queued" || activeRun.status === "running");

  if (loading) {
    return (
      <div className="page fade-in">
        <div className="muted">Loading project…</div>
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className="page fade-in">
        <div className="panel" style={{ padding: 24 }}>
          <h2 className="panel-title">Could not open project</h2>
          <p className="muted">{error || "Project not found."}</p>
          <button className="btn btn-primary" onClick={() => navigate("/create")}>
            <ArrowLeft size={16} /> Back to Create
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="page project-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <button className="btn btn-ghost btn-sm" onClick={() => navigate("/create")} style={{ marginBottom: 8 }}>
            <ArrowLeft size={14} /> Create
          </button>
          <h1 className="page-title">
            {project.name}
            <span className={classNames("pill", project.status === "published" ? "pill-green" : project.status === "installed" ? "pill-blue" : project.status === "error" ? "pill-red" : "pill-warn")} style={{ fontSize: 12, height: 26 }}>
              {project.status}
            </span>
          </h1>
          <p className="page-sub">
            {project.gameSlug} · {adapterLabel} · v{project.version} · {project.files.length} files · updated {timeAgo(project.updatedAt)}
          </p>
          <div className="v12-chip-row" style={{ marginTop: 6 }}>
            {project.templateId && <span className="pill pill-blue">template: {project.templateId}</span>}
            {project.modType && <span className="pill pill-muted">type: {project.modType}</span>}
            {project.creationLevel && <span className="pill pill-muted">creation: {project.creationLevel}</span>}
            {project.license && <span className="pill pill-muted">{project.license}</span>}
            {project.lastVerification && (
              <span className={classNames("pill", project.lastVerification.status === "verified" ? "pill-green" : project.lastVerification.status === "failed" ? "pill-red" : "pill-gold")}>
                verification: {project.lastVerification.status}
              </span>
            )}
          </div>
        </div>
        <div className="page-actions row wrap" style={{ gap: 8 }}>
          <button className="btn btn-secondary btn-sm" onClick={openMetadata}>
            <Pencil size={14} /> Edit details
          </button>
          {isOwner && (
            <>
              <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/agent-bridge?project=${encodeURIComponent(project.id)}`)}>
                <ClipboardCopy size={14} /> Copy to Agent
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/upload?project=${encodeURIComponent(project.id)}&game=${encodeURIComponent(project.gameSlug)}`)}>
                <UploadCloud size={14} /> Upload files
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => void validate()} disabled={busy !== null}>
                {busy === "Validate" ? <LoaderCircle size={14} className="spin" /> : <ShieldCheck size={14} />} Validate
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => void build()} disabled={busy !== null}>
                {busy === "Build" ? <LoaderCircle size={14} className="spin" /> : <Hammer size={14} />} Build
              </button>
              {install ? (
                <>
                  <button className="btn btn-secondary btn-sm" onClick={() => void toggleEnabled()} disabled={busy !== null}>
                    <Wrench size={14} /> {install.status === "disabled" ? "Enable" : "Disable"}
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => void uninstallProject()} disabled={busy !== null}>
                    <Trash2 size={14} /> Uninstall
                  </button>
                </>
              ) : (
                <button className="btn btn-secondary btn-sm" onClick={() => void installProject()} disabled={busy !== null}>
                  {busy === "Install" ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />} Install
                </button>
              )}
              <button className="btn btn-primary btn-sm" onClick={() => void launch()} disabled={busy !== null}>
                {busy === "Launch" ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />} Launch game
              </button>
              <button className="btn btn-primary btn-sm" onClick={() => void publish()} disabled={busy !== null}>
                {busy === "Publish" ? <LoaderCircle size={14} className="spin" /> : <Rocket size={14} />} Publish
              </button>
            </>
          )}
          <button className="btn btn-secondary btn-sm" onClick={() => void exportProject()}>
            <UploadCloud size={14} /> Export
          </button>
          {isOwner && (
            <button className="btn btn-ghost btn-sm btn-icon" onClick={() => void deleteProject()} title="Delete project" aria-label="Delete project">
              <Trash2 size={15} />
            </button>
          )}
        </div>
      </div>

      {compat && (
        <div className="panel" style={{ padding: 12, marginBottom: 14 }}>
          <div className="row wrap" style={{ gap: 8 }}>
            <span className={classNames("pill", compat.canInstall ? "pill-green" : "pill-warn")}>
              {compat.canInstall ? <CheckCircle2 size={12} /> : <XCircle size={12} />} {compat.canInstall ? "Adapter ready" : "Adapter needs setup"}
            </span>
            <span className="muted small">{compat.adapterId}</span>
            {compat.gamePath && <span className="muted small">· {compat.gamePath}</span>}
            {install && <span className="pill pill-blue">Installed · {install.status}</span>}
          </div>
          {[...compat.issues, ...compat.warnings].map((line) => (
            <div key={line} className="muted small" style={{ marginTop: 4 }}>
              {line}
            </div>
          ))}
        </div>
      )}

      <div className="tabs">
        {isOwner && (
          <>
            <button className={classNames("tab", effectiveTab === "files" && "active")} onClick={() => setTab("files")}>
              <FileCode2 size={16} /> Files
            </button>
            <button className={classNames("tab", effectiveTab === "agent" && "active")} onClick={() => setTab("agent")}>
              <Bot size={16} /> AI agent
            </button>
            <button className={classNames("tab", effectiveTab === "copy" && "active")} onClick={() => setTab("copy")}>
              <ClipboardCopy size={16} /> Copy to Agent
            </button>
            <button className={classNames("tab", effectiveTab === "verify" && "active")} onClick={() => setTab("verify")}>
              <ShieldCheck size={16} /> Verify
            </button>
            <button className={classNames("tab", effectiveTab === "history" && "active")} onClick={() => setTab("history")}>
              <History size={16} /> History <span className="tab-count">{project.revisions.length}</span>
            </button>
            <button className={classNames("tab", effectiveTab === "install" && "active")} onClick={() => setTab("install")}>
              <Wrench size={16} /> Install & launch
            </button>
          </>
        )}
        <button className={classNames("tab", effectiveTab === "collab" && "active")} onClick={() => setTab("collab")}>
          <Users size={16} /> Collaborate
        </button>
      </div>

      {effectiveTab === "files" && (
        <div style={{ display: "grid", gridTemplateColumns: "280px minmax(0, 1fr)", gap: 14, alignItems: "start" }}>
          <section className="panel" style={{ padding: 12, maxHeight: "70vh", overflow: "auto" }}>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <strong style={{ fontSize: 13 }}>Project files</strong>
              <button className="btn btn-ghost btn-sm btn-icon" onClick={() => setShowNewFile((v) => !v)} title="New file" aria-label="New file">
                <Plus size={15} />
              </button>
            </div>
            {showNewFile && (
              <div className="row" style={{ gap: 6, marginBottom: 8 }}>
                <input
                  className="input"
                  placeholder="src/new-file.txt"
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void createFile();
                  }}
                />
                <button className="btn btn-primary btn-sm" onClick={() => void createFile()} disabled={busy !== null || !newFileName.trim()}>
                  Add
                </button>
              </div>
            )}
            {project.files.map((file) => (
              <div key={file.path} className="row" style={{ gap: 4, marginBottom: 2 }}>
                <button
                  className={classNames("btn btn-ghost btn-sm", selectedPath === file.path && "active")}
                  style={{ flex: 1, justifyContent: "flex-start", textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  onClick={() => void openFile(file.path)}
                  title={file.path}
                >
                  <FileCode2 size={13} /> {file.path}
                </button>
                <button className="btn btn-ghost btn-sm btn-icon" onClick={() => void deleteFile(file.path)} title={`Delete ${file.path}`} aria-label={`Delete ${file.path}`}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </section>

          <section className="panel" style={{ padding: 12 }}>
            {selectedPath ? (
              <>
                <div className="row wrap" style={{ gap: 8, justifyContent: "space-between", marginBottom: 8 }}>
                  <div>
                    <strong style={{ fontSize: 13 }}>{selectedPath}</strong>
                    <span className="muted small"> · {selectedFile ? formatBytes(selectedFile.sizeBytes) : ""}</span>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    {dirty && <span className="pill pill-warn">Unsaved</span>}
                    <button className="btn btn-primary btn-sm" onClick={() => void saveFile()} disabled={!dirty || busy !== null}>
                      {busy === "save" ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />} Save
                    </button>
                  </div>
                </div>
                {fileLoading ? (
                  <div className="muted">Loading file…</div>
                ) : (
                  <textarea
                    className="textarea"
                    style={{ minHeight: "55vh", fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: 12.5, lineHeight: 1.55 }}
                    value={fileContent}
                    onChange={(e) => setFileContent(e.target.value)}
                    spellCheck={false}
                  />
                )}
              </>
            ) : (
              <div className="muted" style={{ padding: 24, textAlign: "center" }}>
                <FolderOpen size={28} style={{ marginBottom: 8 }} />
                <div>Select a file to edit, or create a new one.</div>
              </div>
            )}
          </section>
        </div>
      )}

      {effectiveTab === "agent" && (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 14, alignItems: "start" }}>
          <section className="panel" style={{ padding: 14 }}>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <h2 className="panel-title">
                <Bot size={18} /> Run a coding agent
              </h2>
              <button className="btn btn-secondary btn-sm" onClick={() => navigate("/agents")}>
                <Bot size={14} /> Agent Manager
              </button>
            </div>
            <p className="hint" style={{ marginBottom: 10 }}>
              Every agent receives the same MashForge Task Contract. MashForge snapshots the project before each run, streams output, and lets you review or roll back changes.
            </p>
            <div className="field">
              <label className="label" htmlFor="project-agent">Agent for this project</label>
              <select id="project-agent" className="input" value={selectedAgentId} onChange={(e) => void chooseAgent(e.target.value)}>
                <option value="builtin">MashForge built-in agent</option>
                {(agentState?.agents || []).map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}{agent.approved ? "" : " (needs approval)"}{agent.enabled ? "" : " (disabled)"}
                  </option>
                ))}
              </select>
            </div>
            {selectedAgent && (
              <div className="project-agent-summary">
                <div className="row wrap" style={{ gap: 6 }}>
                  <span className={classNames("pill", selectedAgent.approved ? "pill-green" : "pill-gold")}>{selectedAgent.approved ? "Approved" : "Needs approval"}</span>
                  <span className={classNames("pill", selectedAgent.permissions.fileAccess ? "pill-green" : "pill-muted")}>Files: {selectedAgent.permissions.fileAccess ? "allowed" : "not granted"}</span>
                  <span className={classNames("pill", selectedAgent.permissions.shell ? "pill-green" : "pill-muted")}>Shell: {selectedAgent.permissions.shell ? "allowed" : "not granted"}</span>
                  <span className="muted small mono">{selectedAgent.instructionFile || selectedAgent.instructionStyle}</span>
                </div>
                {!selectedAgent.approved && (
                  <div className="form-error" style={{ padding: 10, marginTop: 8 }}>
                    This agent is not approved yet. Open Agent Manager to approve its executable and grant project access.
                    <div style={{ marginTop: 8 }}><button className="btn btn-secondary btn-sm" onClick={() => navigate("/agents")}>Open Agent Manager</button></div>
                  </div>
                )}
                {selectedAgent.approved && !selectedAgent.permissions.shell && (selectedAgent.capabilities?.shell ?? true) && (
                  <div className="form-error" style={{ padding: 10, marginTop: 8 }}>
                    This agent declares shell capability, but shell access is not granted. Re-approve it in Agent Manager with shell access to run it.
                  </div>
                )}
              </div>
            )}
            {selectedBuiltin && providers.length === 0 ? (
              <div className="form-error" style={{ padding: 12 }}>
                No AI provider configured. Add one in Settings → AI & modding (OpenAI, Anthropic, Ollama, LM Studio, or any OpenAI-compatible endpoint), choose an external agent above, or use Copy to Agent — it works with any agent and needs no provider configuration.
                <div className="row wrap" style={{ marginTop: 8, gap: 8 }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => navigate("/settings?tab=ai")}>
                    Open AI settings
                  </button>
                  <button className="btn btn-primary btn-sm" onClick={() => navigate(`/agent-bridge?project=${encodeURIComponent(project.id)}`)}>
                    <ClipboardCopy size={14} /> Copy to Agent
                  </button>
                </div>
              </div>
            ) : (
              <>
                {selectedBuiltin && (
                  <div className="form-grid two-col">
                    <div className="field">
                      <label className="label" htmlFor="project-provider">Provider</label>
                      <select id="project-provider" className="input" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
                        {providers.map((provider) => (
                          <option key={provider.id} value={provider.id}>
                            {provider.name} · {provider.model}
                            {provider.workspaceAccess ? ` · ${provider.workspaceAccess}` : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="project-role">Role</label>
                      <select id="project-role" className="input" value={runRole} onChange={(e) => setRunRole(e.target.value as AgentRole)}>
                        {ROLE_OPTIONS.map((option) => (
                          <option key={option.id} value={option.id}>{option.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
                {selectedBuiltin && providers.find((item) => item.id === providerId)?.workspaceAccess === "read-only" && (
                  <div className="v13-note" style={{ marginBottom: 8 }}>
                    <ShieldCheck size={15} />
                    <div>This provider is configured as read-only. The agent can inspect files and run validation, but file writes and shell commands are blocked.</div>
                  </div>
                )}
                <div className="field">
                  <label className="label" htmlFor="project-prompt">What should the agent change?</label>
                  <textarea
                    id="project-prompt"
                    className="textarea"
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="Example: Rename the diamond items to match the pack theme, add a second language entry, then validate and build."
                    style={{ minHeight: 110 }}
                  />
                </div>
                <div className="row wrap" style={{ gap: 8 }}>
                  <button className="btn btn-primary" onClick={() => void startRun()} disabled={startingRun || !prompt.trim() || !selectedAgentReady || runActive}>
                    {startingRun ? <LoaderCircle size={15} className="spin" /> : <Bot size={15} />} Start agent run
                  </button>
                  <button className="btn btn-secondary" onClick={() => navigate(`/agent-bridge?project=${encodeURIComponent(project.id)}`)}>
                    <ClipboardCopy size={15} /> Copy to Agent instead
                  </button>
                  {runActive && (
                    <button className="btn btn-secondary" onClick={() => void cancelRun()}>
                      <Square size={14} /> Cancel
                    </button>
                  )}
                </div>
                {selectedBuiltin && aiSettings?.allowFallback && aiSettings.fallbackProviderId && (
                  <div className="muted small" style={{ marginTop: 8 }}>
                    Explicit fallback is enabled: if the selected provider fails with a quota, auth, model, timeout, or availability error, MashForge will retry with the configured fallback provider and record it on the run. It never switches silently.
                  </div>
                )}
                {selectedBuiltin && aiSettings && !aiSettings.allowCommands && (
                  <div className="muted small" style={{ marginTop: 8 }}>
                    Shell commands are disabled in Settings → AI & modding. The built-in agent can still edit files and use Validate/Build tools.
                  </div>
                )}
              </>
            )}
          </section>

          <section className="panel" style={{ padding: 14 }}>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <h2 className="panel-title">
                <FileCode2 size={18} /> Run activity
              </h2>
              {activeRun && (
                <span className={classNames("pill", activeRun.status === "completed" ? "pill-green" : activeRun.status === "failed" ? "pill-red" : activeRun.status === "cancelled" ? "pill-warn" : "pill-blue")}>
                  {activeRun.status}
                </span>
              )}
            </div>
            {!activeRun ? (
              <div className="muted">Start a run to see tool calls, file edits, validation, build output, and review controls here.</div>
            ) : (
              <>
                <div className="muted small" style={{ marginBottom: 8 }}>
                  {activeRun.providerName} · {activeRun.model} · {activeRun.steps.length} steps
                  {activeRun.filesChanged.length > 0 ? ` · ${activeRun.filesChanged.length} files changed` : ""}
                  {activeRun.instructionFile ? ` · contract: ${activeRun.instructionFile}` : ""}
                </div>
                {activeRun.summary && <div className="panel" style={{ padding: 10, marginBottom: 8 }}>{activeRun.summary}</div>}
                {activeRun.fallbackUsed && (
                  <div className="v13-note" style={{ marginBottom: 8 }}>
                    <RefreshCw size={15} />
                    <div>Fallback provider used: <strong>{activeRun.fallbackProviderName || activeRun.fallbackProviderId}</strong>. The primary provider failed and the configured fallback completed the run.</div>
                  </div>
                )}
                {activeRun.error && (
                  <div className="form-error" style={{ padding: 10, marginBottom: 8 }}>
                    <div>{activeRun.error}</div>
                    {activeRun.errorKind && <div className="small" style={{ marginTop: 4 }}>Error type: {activeRun.errorKind}{activeRun.errorCode ? ` (${activeRun.errorCode})` : ""}</div>}
                    {activeRun.suggestion && <div className="small" style={{ marginTop: 4 }}>{activeRun.suggestion}</div>}
                    <div style={{ marginTop: 8 }}>
                      <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/agent-bridge?project=${encodeURIComponent(project.id)}`)}>
                        <ClipboardCopy size={14} /> Use Copy to Agent instead
                      </button>
                    </div>
                  </div>
                )}
                {activeRun.filesChanged.length > 0 && (
                  <div className="panel" style={{ padding: 10, marginBottom: 8 }}>
                    <strong style={{ fontSize: 12.5 }}>Files changed</strong>
                    <div className="muted small" style={{ marginTop: 4, overflowWrap: "anywhere" }}>{activeRun.filesChanged.join(", ")}</div>
                  </div>
                )}
                {activeRun.external && activeRun.status === "completed" && activeRun.reviewStatus === "pending" && (
                  <div className="panel" style={{ padding: 10, marginBottom: 8 }}>
                    <strong style={{ fontSize: 12.5 }}>Review changes</strong>
                    <div className="muted small" style={{ marginTop: 4 }}>Accept to keep the agent's changes, or reject to restore the pre-run snapshot.</div>
                    <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
                      <button className="btn btn-primary btn-sm" onClick={() => void reviewRun("accept")} disabled={busy !== null}>
                        <CheckCircle2 size={14} /> Accept changes
                      </button>
                      <button className="btn btn-danger btn-sm" onClick={() => void reviewRun("reject")} disabled={busy !== null}>
                        <History size={14} /> Reject & roll back
                      </button>
                    </div>
                  </div>
                )}
                <div style={{ maxHeight: "48vh", overflow: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
                  {activeRun.steps.map((step) => (
                    <div key={step.id} className="panel" style={{ padding: 8 }}>
                      <div className="row" style={{ gap: 6 }}>
                        <span className="pill" style={{ height: 20, fontSize: 10 }}>{step.type}</span>
                        <strong style={{ fontSize: 12.5 }}>{step.title}</strong>
                      </div>
                      {step.detail && <div className="muted small" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>{step.detail.slice(0, 1200)}</div>}
                      {step.output && <pre className="instructions-code" style={{ maxHeight: 160, marginTop: 6 }}>{step.output.slice(0, 2000)}</pre>}
                    </div>
                  ))}
                </div>
                {activeRun.revisionId && (
                  <button className="btn btn-secondary btn-sm" style={{ marginTop: 8 }} onClick={() => void rollback(activeRun.revisionId!)} disabled={busy !== null}>
                    <History size={14} /> Roll back this run
                  </button>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {effectiveTab === "copy" && <CopyToAgentPanel fixedProjectId={project.id} />}

      {effectiveTab === "verify" && <VerificationPanel projectId={project.id} onProjectChange={refresh} />}

      {effectiveTab === "history" && (
        <div className="v13-two-col">
          <section className="panel" style={{ padding: 14 }}>
            <h2 className="panel-title">
              <History size={18} /> Lifecycle events <span className="pill pill-muted">{project.history?.length || 0}</span>
            </h2>
            {!project.history || project.history.length === 0 ? (
              <div className="muted">No lifecycle events recorded yet.</div>
            ) : (
              <div className="v12-list">
                {[...project.history].reverse().map((event) => (
                  <div className="v12-row-card" key={event.id}>
                    <div className="v12-row-main">
                      <div className="v12-row-title">
                        <span className="pill pill-muted">{event.type}</span>
                        {event.message}
                      </div>
                      {event.detail && <div className="muted small">{event.detail}</div>}
                      <div className="muted small">{timeAgo(event.at)}{event.actor ? ` · ${event.actor}` : ""}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
          <section className="panel" style={{ padding: 14 }}>
            <h2 className="panel-title">
              <History size={18} /> Snapshots <span className="pill pill-muted">{project.revisions.length}</span>
            </h2>
            {project.revisions.length === 0 ? (
              <div className="muted">No snapshots yet. Every AI run, import, and merge saves a snapshot before editing.</div>
            ) : (
              <div className="v12-list">
                {[...project.revisions].reverse().map((revision) => (
                  <div className="v12-row-card" key={revision.id}>
                    <div className="v12-row-main">
                      <div className="v12-row-title">{revision.label}</div>
                      <div className="muted small">
                        {timeAgo(revision.createdAt)} · {revision.files.length} files · {revision.id.slice(0, 8)}
                      </div>
                    </div>
                    <button className="btn btn-secondary btn-sm" onClick={() => void rollback(revision.id)} disabled={busy !== null}>
                      <History size={14} /> Roll back
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {effectiveTab === "install" && (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 14, alignItems: "start" }}>
          <section className="panel" style={{ padding: 14 }}>
            <h2 className="panel-title">
              <Wrench size={18} /> Installation
            </h2>
            {install ? (
              <>
                <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
                  <span className={classNames("pill", install.status === "installed" ? "pill-green" : "pill-warn")}>{install.status}</span>
                  <span className="muted small">{install.files.length} files</span>
                </div>
                <div className="muted small" style={{ marginBottom: 4 }}>Target folder</div>
                <code style={{ display: "block", padding: 8, background: "var(--panel-2)", borderRadius: 6, fontSize: 12, overflowWrap: "anywhere" }}>{install.targetDir}</code>
                <div className="muted small" style={{ margin: "8px 0 4px" }}>Backup folder</div>
                <code style={{ display: "block", padding: 8, background: "var(--panel-2)", borderRadius: 6, fontSize: 12, overflowWrap: "anywhere" }}>{install.backupDir}</code>
                <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => void toggleEnabled()} disabled={busy !== null}>
                    <Wrench size={14} /> {install.status === "disabled" ? "Enable mod" : "Disable mod"}
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => void uninstallProject()} disabled={busy !== null}>
                    <Trash2 size={14} /> Uninstall & restore
                  </button>
                  <button className="btn btn-primary btn-sm" onClick={() => void launch()} disabled={busy !== null}>
                    <Play size={14} /> Launch game
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="muted">This mod is not installed yet. Validate and build first, then install it into the game folder with a backup.</p>
                <div className="row wrap" style={{ gap: 8 }}>
                  <button className="btn btn-primary btn-sm" onClick={() => void installProject()} disabled={busy !== null}>
                    <Download size={14} /> Install mod
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => void validate()} disabled={busy !== null}>
                    <ShieldCheck size={14} /> Validate first
                  </button>
                </div>
              </>
            )}
          </section>

          <section className="panel" style={{ padding: 14 }}>
            <h2 className="panel-title">
              <ShieldCheck size={18} /> Validation & build
            </h2>
            {validation && (
              <div style={{ marginBottom: 10 }}>
                <div className={classNames("pill", validation.ok ? "pill-green" : "pill-red")}>{validation.ok ? "Validation passed" : "Validation failed"}</div>
                {validation.errors.map((line) => (
                  <div key={line} className="muted small" style={{ color: "var(--danger, #ef4444)", marginTop: 4 }}>{line}</div>
                ))}
                {validation.warnings.map((line) => (
                  <div key={line} className="muted small" style={{ marginTop: 4 }}>{line}</div>
                ))}
                {validation.conflicts.length > 0 && (
                  <div className="muted small" style={{ marginTop: 6 }}>
                    Conflicts: {validation.conflicts.map((c) => `${c.path} with ${c.withProjectName}`).join("; ")}
                  </div>
                )}
              </div>
            )}
            {buildResult && (
              <div style={{ marginBottom: 10 }}>
                <div className={classNames("pill", buildResult.ok ? "pill-green" : "pill-red")}>{buildResult.ok ? "Build succeeded" : "Build failed"}</div>
                <pre className="instructions-code" style={{ maxHeight: 180, marginTop: 6 }}>{buildResult.log.slice(0, 3000)}</pre>
              </div>
            )}
            {launchResult && (
              <div style={{ marginBottom: 10 }}>
                <div className={classNames("pill", launchResult.ok ? "pill-green" : "pill-red")}>{launchResult.ok ? "Launch succeeded" : "Launch failed"}</div>
                <div className="muted small" style={{ marginTop: 4 }}>{launchResult.message}</div>
              </div>
            )}
            {!validation && !buildResult && !launchResult && (
              <div className="muted">Run Validate or Build to see adapter checks, dependency issues, conflicts, and build output.</div>
            )}
            {project.lastBuild && (
              <div className="muted small" style={{ marginTop: 8 }}>
                Last build: {project.lastBuild.ok ? "passed" : "failed"} {timeAgo(project.lastBuild.at)}
              </div>
            )}
            {project.releaseArtifacts && project.releaseArtifacts.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <div className="muted small" style={{ marginBottom: 4 }}>Release artifacts</div>
                <div className="v12-list">
                  {project.releaseArtifacts.map((artifact) => (
                    <div className="v12-row-card" key={artifact.path}>
                      <div className="v12-row-main">
                        <div className="v12-row-title">
                          {artifact.name}
                          <span className="pill pill-muted">{artifact.kind}</span>
                          {artifact.reproducible && <span className="pill pill-green">reproducible</span>}
                        </div>
                        <div className="muted small">{formatBytes(artifact.sizeBytes)} · {timeAgo(artifact.createdAt)}</div>
                        <code className="v12-code-inline">{artifact.sha256}</code>
                      </div>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() =>
                          void apiClient
                            .downloadProjectArtifact(project.id, artifact.path, artifact.name)
                            .then((res) => toast({ kind: "success", title: "Artifact downloaded", text: `SHA-256 ${res.sha256.slice(0, 16)}…` }))
                            .catch((err) => toast({ kind: "error", title: "Download failed", text: err instanceof Error ? err.message : undefined }))
                        }
                      >
                        <Download size={14} /> Download
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {effectiveTab === "collab" && <CollabPanel project={project} onProjectChange={refresh} />}

      <Modal
        open={metadataOpen}
        onClose={() => setMetadataOpen(false)}
        size="wide"
        title={<><Pencil size={20} /> Edit project details</>}
        subtitle="These fields are stored in mashforge.mod.json and used by builds, release artifacts, and Mod Catalog publishing."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setMetadataOpen(false)} disabled={savingMetadata}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void saveMetadata()} disabled={savingMetadata || metadataForm.name.trim().length < 2}>
              {savingMetadata ? <span className="btn-spinner" /> : <Save size={15} />} Save details
            </button>
          </>
        }
      >
        <div className="form-grid two-col">
          <label className="field"><span>Name</span><input value={metadataForm.name} onChange={(e) => setMetadataForm({ ...metadataForm, name: e.target.value })} /></label>
          <label className="field"><span>Version</span><input value={metadataForm.version} onChange={(e) => setMetadataForm({ ...metadataForm, version: e.target.value })} placeholder="1.0.0" /></label>
          <label className="field span-2"><span>Description</span><textarea rows={2} value={metadataForm.description} onChange={(e) => setMetadataForm({ ...metadataForm, description: e.target.value })} /></label>
          <label className="field span-2"><span>Changelog</span><textarea rows={3} value={metadataForm.changelog} onChange={(e) => setMetadataForm({ ...metadataForm, changelog: e.target.value })} placeholder="What changed in this version?" /></label>
          <label className="field"><span>Tags (comma separated)</span><input value={metadataForm.tags} onChange={(e) => setMetadataForm({ ...metadataForm, tags: e.target.value })} placeholder="gameplay, textures" /></label>
          <label className="field"><span>Game version</span><input value={metadataForm.gameVersion} onChange={(e) => setMetadataForm({ ...metadataForm, gameVersion: e.target.value })} placeholder="1.21" /></label>
          <label className="field"><span>Loader</span><input value={metadataForm.loader} onChange={(e) => setMetadataForm({ ...metadataForm, loader: e.target.value })} placeholder="resource-pack / smapi / skse…" /></label>
          <label className="field"><span>License</span><input value={metadataForm.license} onChange={(e) => setMetadataForm({ ...metadataForm, license: e.target.value })} placeholder="MIT" /></label>
          <label className="field span-2"><span>Source URL</span><input value={metadataForm.sourceUrl} onChange={(e) => setMetadataForm({ ...metadataForm, sourceUrl: e.target.value })} placeholder="https://example.com/my-mod" /></label>
          <label className="field span-2"><span>Compatibility notes (one per line)</span><textarea rows={2} value={metadataForm.compatibility} onChange={(e) => setMetadataForm({ ...metadataForm, compatibility: e.target.value })} placeholder="Minecraft Java 1.21" /></label>
          <label className="field span-2">
            <span>Dependencies (one per line: id | name | version | optional)</span>
            <textarea rows={2} value={metadataForm.dependencies} onChange={(e) => setMetadataForm({ ...metadataForm, dependencies: e.target.value })} placeholder="base-pack | Base Pack | 1.0.0 | optional" />
          </label>
          <label className="checkbox-row span-2">
            <input type="checkbox" checked={metadataForm.reproducible} onChange={(e) => setMetadataForm({ ...metadataForm, reproducible: e.target.checked })} />
            <span>Reproducible builds (deterministic zip timestamps and ordering)</span>
          </label>
        </div>
      </Modal>
    </div>
  );
}
