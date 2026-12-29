import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronRight,
  CircleSlash,
  Cpu,
  ExternalLink,
  FileCode2,
  FolderOpen,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import type {
  AgentCapabilities,
  AgentManagerState,
  AgentProviderStatus,
  AgentRun,
  DetectedAgent,
  ExternalAgentConfig,
  ModProject,
} from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { Modal } from "../components/Modal";
import { classNames, timeAgo } from "../lib/format";

const CAPABILITY_LABELS: { key: keyof AgentCapabilities; label: string }[] = [
  { key: "fileRead", label: "File reading" },
  { key: "fileEdit", label: "File editing" },
  { key: "shell", label: "Shell execution" },
  { key: "build", label: "Build execution" },
  { key: "toolCalling", label: "Tool calling" },
  { key: "streaming", label: "Streaming output" },
  { key: "cancellation", label: "Cancellation" },
  { key: "permissions", label: "Permission controls" },
  { key: "snapshotRollback", label: "Snapshot / rollback" },
];

const KIND_OPTIONS: { value: ExternalAgentConfig["kind"]; label: string }[] = [
  { value: "capy", label: "Capy (primary · official API)" },
  { value: "deepai-code", label: "DeepAI Code (secondary · CLI)" },
  { value: "freecode", label: "FreeCode (third · Desktop automation)" },
  { value: "freebuff", label: "Freebuff (fourth · Interactive CLI)" },
  { value: "opencode", label: "OpenCode" },
  { value: "claude-code", label: "Claude Code" },
  { value: "codex", label: "Codex CLI" },
  { value: "aider", label: "Aider" },
  { value: "continue", label: "Continue" },
  { value: "cline", label: "Cline" },
  { value: "roo-code", label: "Roo Code" },
  { value: "custom", label: "Custom / other compatible agent" },
];

const INTEGRATION_LABELS: Record<string, string> = {
  api: "Official API",
  cli: "Headless CLI",
  "copy-to-agent": "Copy to Agent",
  "cli-interactive": "Interactive CLI",
  desktop: "Desktop automation",
};

const PROVIDER_STATUSES: AgentProviderStatus[] = [
  "NOT IMPLEMENTED",
  "BLOCKED",
  "CONNECTED",
  "PARTIALLY SUPPORTED",
  "FUNCTIONAL",
  "ACCEPTED",
  "REGRESSION",
];

function providerStatusClass(status?: AgentProviderStatus): string {
  if (status === "ACCEPTED") return "pill-green";
  if (status === "FUNCTIONAL" || status === "CONNECTED") return "pill-blue";
  if (status === "PARTIALLY SUPPORTED") return "pill-gold";
  if (status === "REGRESSION") return "pill-red";
  return "pill-muted";
}

function integrationForKind(kind: ExternalAgentConfig["kind"]): string {
  if (kind === "capy") return "api";
  if (kind === "freecode") return "desktop";
  if (kind === "freebuff") return "cli-interactive";
  return "cli";
}

function requiresExecutable(kind: ExternalAgentConfig["kind"]): boolean {
  return integrationForKind(kind) === "cli";
}

const STYLE_OPTIONS: { value: ExternalAgentConfig["instructionStyle"]; label: string }[] = [
  { value: "agents-md", label: "AGENTS.md" },
  { value: "claude-md", label: "CLAUDE.md" },
  { value: "conventions-md", label: "CONVENTIONS.md (Aider)" },
  { value: "clinerules", label: ".clinerules/mashforge.md" },
  { value: "roo-rules", label: ".roo/rules/mashforge.md" },
  { value: "continue-rules", label: ".continue/rules/mashforge.md" },
  { value: "system-prompt", label: "System prompt / contract file" },
  { value: "stdin", label: "Stdin" },
];

interface AgentFormState {
  id: string | null;
  kind: ExternalAgentConfig["kind"];
  name: string;
  executable: string;
  argsTemplate: string;
  instructionStyle: ExternalAgentConfig["instructionStyle"];
  instructionFile: string;
  workingDir: string;
  model: string;
  provider: string;
  env: string;
  enabled: boolean;
  capabilities: AgentCapabilities;
}

const DEFAULT_CAPS: AgentCapabilities = {
  fileRead: true,
  fileEdit: true,
  shell: true,
  build: true,
  toolCalling: false,
  streaming: true,
  cancellation: true,
  permissions: true,
  snapshotRollback: true,
};

function emptyForm(): AgentFormState {
  return {
    id: null,
    kind: "custom",
    name: "",
    executable: "",
    argsTemplate: "{prompt}",
    instructionStyle: "agents-md",
    instructionFile: "",
    workingDir: "",
    model: "",
    provider: "",
    env: "",
    enabled: true,
    capabilities: { ...DEFAULT_CAPS },
  };
}

function formFromAgent(agent: ExternalAgentConfig): AgentFormState {
  return {
    id: agent.id,
    kind: agent.kind,
    name: agent.name,
    executable: agent.executable,
    argsTemplate: agent.argsTemplate.join("\n"),
    instructionStyle: agent.instructionStyle,
    instructionFile: agent.instructionFile || "",
    workingDir: agent.workingDir || "",
    model: agent.model || "",
    provider: agent.provider || "",
    env: Object.entries(agent.env || {}).map(([key, value]) => `${key}=${value}`).join("\n"),
    enabled: agent.enabled,
    capabilities: { ...DEFAULT_CAPS, ...(agent.capabilities || {}) },
  };
}

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    out[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return out;
}

function CapabilityChips({ capabilities }: { capabilities: AgentCapabilities }) {
  return (
    <div className="capability-chips">
      {CAPABILITY_LABELS.map(({ key, label }) => (
        <span key={key} className={classNames("capability-chip", capabilities[key] ? "yes" : "no")} title={capabilities[key] ? "Supported" : "Not supported by this agent"}>
          {capabilities[key] ? <CheckCircle2 size={12} /> : <CircleSlash size={12} />} {label}
        </span>
      ))}
    </div>
  );
}

export function Agents() {
  const navigate = useNavigate();
  const { toast } = useApp();
  const [state, setState] = useState<AgentManagerState | null>(null);
  const [projects, setProjects] = useState<ModProject[]>([]);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<AgentFormState>(emptyForm());
  const [approval, setApproval] = useState<ExternalAgentConfig | null>(null);
  const [approveFile, setApproveFile] = useState(true);
  const [approveShell, setApproveShell] = useState(false);
  const [testResult, setTestResult] = useState<{ id: string; ok: boolean; message: string } | null>(null);
  const [copyAgent, setCopyAgent] = useState<ExternalAgentConfig | null>(null);
  const [copyProjectId, setCopyProjectId] = useState("");
  const [copyPrompt, setCopyPrompt] = useState("");
  const [acceptanceAgent, setAcceptanceAgent] = useState<ExternalAgentConfig | null>(null);
  const [acceptStatus, setAcceptStatus] = useState<AgentProviderStatus>("CONNECTED");
  const [acceptEvidence, setAcceptEvidence] = useState("");
  const [acceptNotes, setAcceptNotes] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [stateRes, projectsRes, runsRes] = await Promise.all([
        apiClient.agents(),
        apiClient.projects(),
        apiClient.allAgentRuns(),
      ]);
      setState(stateRes);
      setProjects(projectsRes.projects || []);
      setRuns(runsRes.runs || []);
    } catch (err) {
      toast({ kind: "error", title: "Could not load Agent Manager", text: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasActive = runs.some((run) => run.status === "queued" || run.status === "running");
  useEffect(() => {
    if (!hasActive) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await apiClient.allAgentRuns();
        setRuns(res.runs || []);
      } catch {
        // ignore polling errors
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [hasActive]);

  const openCreate = (detected?: DetectedAgent) => {
    const base = emptyForm();
    if (detected) {
      base.kind = detected.kind;
      base.name = detected.name;
      base.executable = detected.executable || "";
      base.argsTemplate = detected.defaultArgs.join("\n");
      base.instructionStyle = detected.instructionStyle;
      base.instructionFile = detected.instructionFile;
      base.capabilities = { ...detected.capabilities };
    }
    setForm(base);
    setFormOpen(true);
  };

  const openEdit = (agent: ExternalAgentConfig) => {
    setForm(formFromAgent(agent));
    setFormOpen(true);
  };

  const saveAgent = async () => {
    if (!form.name.trim()) {
      toast({ kind: "warn", title: "Agent needs a display name" });
      return;
    }
    if (requiresExecutable(form.kind) && !form.executable.trim()) {
      toast({ kind: "warn", title: "This agent type needs an executable path" });
      return;
    }
    setBusy("save-agent");
    try {
      const payload = {
        kind: form.kind,
        name: form.name.trim(),
        executable: form.executable.trim(),
        argsTemplate: form.argsTemplate.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
        instructionStyle: form.instructionStyle,
        instructionFile: form.instructionFile.trim() || null,
        workingDir: form.workingDir.trim() || null,
        model: form.model.trim() || null,
        provider: form.provider.trim() || null,
        env: parseEnv(form.env),
        enabled: form.enabled,
        capabilities: form.capabilities,
      };
      if (form.id) await apiClient.updateAgent(form.id, payload);
      else await apiClient.createAgent(payload);
      setFormOpen(false);
      await load();
      toast({ kind: "success", title: form.id ? "Agent updated" : "Agent added", text: "Approve the executable before running it." });
    } catch (err) {
      toast({ kind: "error", title: "Could not save agent", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const detect = async () => {
    setBusy("detect");
    try {
      await apiClient.detectAgents();
      await load();
      toast({ kind: "success", title: "Agent detection refreshed" });
    } catch (err) {
      toast({ kind: "error", title: "Detection failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const testAgent = async (agent: ExternalAgentConfig) => {
    setBusy(`test-${agent.id}`);
    setTestResult(null);
    try {
      const res = await apiClient.testAgent(agent.id);
      setTestResult({ id: agent.id, ok: res.ok, message: res.message });
      toast({ kind: res.ok ? "success" : "warn", title: res.ok ? "Agent responded" : "Agent test needs attention", text: res.message.slice(0, 180) });
      await load();
    } catch (err) {
      toast({ kind: "error", title: "Agent test failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const approve = async () => {
    if (!approval) return;
    setBusy("approve");
    try {
      await apiClient.approveAgent(approval.id, { fileAccess: approveFile, shell: approveShell });
      setApproval(null);
      await load();
      toast({ kind: "success", title: "Agent approved", text: approval.executable ? "The executable hash and permissions were recorded." : "The provider permissions were recorded." });
    } catch (err) {
      toast({ kind: "error", title: "Could not approve agent", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const openCopyTask = (agent: ExternalAgentConfig) => {
    if (projects.length === 0) {
      toast({ kind: "warn", title: "Create a mod project first", text: "Copy to Agent packages are generated from a project." });
      return;
    }
    setCopyAgent(agent);
    setCopyProjectId(projects[0].id);
    setCopyPrompt("");
  };

  const createCopyTask = async () => {
    if (!copyAgent || !copyProjectId || !copyPrompt.trim()) {
      toast({ kind: "warn", title: "Choose a project and describe the task" });
      return;
    }
    setBusy("copy-task");
    try {
      const res = await apiClient.createAgentCopyTask(copyProjectId, copyAgent.id, { prompt: copyPrompt.trim() });
      setCopyAgent(null);
      toast({ kind: "success", title: "Copy to Agent package created", text: `Task ${res.task.id.slice(0, 8)} is ready to export.` });
      navigate("/agent-bridge");
    } catch (err) {
      toast({ kind: "error", title: "Could not create Copy to Agent package", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const openAcceptance = (agent: ExternalAgentConfig) => {
    setAcceptanceAgent(agent);
    setAcceptStatus(agent.providerStatus || "CONNECTED");
    setAcceptEvidence((agent.acceptance?.evidence || []).join("\n"));
    setAcceptNotes(agent.acceptance?.notes || "");
  };

  const recordAcceptance = async () => {
    if (!acceptanceAgent) return;
    setBusy("acceptance");
    try {
      await apiClient.recordAgentAcceptance(acceptanceAgent.id, {
        status: acceptStatus,
        evidence: acceptEvidence.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
        notes: acceptNotes.trim() || null,
      });
      setAcceptanceAgent(null);
      await load();
      toast({ kind: "success", title: "Provider status recorded", text: `${acceptanceAgent.name}: ${acceptStatus}` });
    } catch (err) {
      toast({ kind: "error", title: "Could not record provider status", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const updateModel = async (agent: ExternalAgentConfig, model: string) => {
    setBusy(`model-${agent.id}`);
    try {
      await apiClient.updateAgent(agent.id, { model: model || null });
      await load();
      toast({ kind: "success", title: "Model updated" });
    } catch (err) {
      toast({ kind: "error", title: "Could not update model", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const removeAgent = async (agent: ExternalAgentConfig) => {
    if (!window.confirm(`Delete agent ${agent.name}?`)) return;
    setBusy(`delete-${agent.id}`);
    try {
      await apiClient.deleteAgent(agent.id);
      await load();
      toast({ kind: "success", title: "Agent deleted" });
    } catch (err) {
      toast({ kind: "error", title: "Could not delete agent", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const setDefault = async (agentId: string) => {
    setBusy(`default-${agentId}`);
    try {
      await apiClient.setDefaultAgent(agentId);
      await load();
      toast({ kind: "success", title: "Default agent updated" });
    } catch (err) {
      toast({ kind: "error", title: "Could not set default agent", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const assign = async (projectId: string, agentId: string) => {
    setBusy(`assign-${projectId}`);
    try {
      await apiClient.assignAgent(projectId, agentId);
      await load();
      toast({ kind: "success", title: "Project agent assigned" });
    } catch (err) {
      toast({ kind: "error", title: "Could not assign agent", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const cancelRun = async (run: AgentRun) => {
    setBusy(`cancel-${run.id}`);
    try {
      await apiClient.cancelAgentRun(run.id);
      const res = await apiClient.allAgentRuns();
      setRuns(res.runs || []);
      toast({ kind: "success", title: "Run cancelled" });
    } catch (err) {
      toast({ kind: "error", title: "Could not cancel run", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const reviewRun = async (run: AgentRun, action: "accept" | "reject") => {
    setBusy(`review-${run.id}`);
    try {
      await apiClient.reviewAgentRun(run.id, action);
      const res = await apiClient.allAgentRuns();
      setRuns(res.runs || []);
      toast({ kind: "success", title: action === "accept" ? "Changes accepted" : "Changes rejected and rolled back" });
    } catch (err) {
      toast({ kind: "error", title: "Could not review run", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const agents = state?.agents ?? [];
  const detected = state?.detected ?? [];
  const defaultAgentId = state?.defaultAgentId || "builtin";
  const assignments = state?.assignments ?? {};
  const agentName = (id: string) => (id === "builtin" ? "MashForge built-in" : agents.find((agent) => agent.id === id)?.name || id);
  const projectName = (id: string) => projects.find((project) => project.id === id)?.name || id;
  const configuredKinds = useMemo(() => new Set(agents.map((agent) => agent.kind)), [agents]);

  return (
    <div className="page agents-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">Agent Manager</h1>
          <p className="page-sub">Connect an AI coding agent to help build mods. Start with Copy to Agent — no installation required — or add a provider you already use. Provider priority: Capy (official API), DeepAI Code (CLI), FreeCode (Copy to Agent), Freebuff (Copy to Agent). Existing built-in, OpenCode, Claude Code, Codex, Aider, Continue, Cline, Roo Code, and custom agents remain supported.</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-secondary" onClick={() => void detect()} disabled={busy === "detect"}>
            {busy === "detect" ? <span className="btn-spinner" /> : <RefreshCw size={15} />} Detect installed agents
          </button>
          <button className="btn btn-primary" onClick={() => openCreate()}>
            <Plus size={15} /> Add external agent
          </button>
        </div>
      </div>

      <div className="agent-safety-banner">
        <ShieldCheck size={18} />
        <div>
          <strong>Approval is required before any external provider runs.</strong> For CLI agents MashForge records the executable path and SHA-256 hash and refuses to run if it changes. API keys are stored locally, masked in the API, and never written to task packages or logs. Copy to Agent providers never execute automatically: MashForge creates a package and you import the returned files for review and rollback.
        </div>
      </div>

      {loading ? (
        <div className="panel"><LoaderCircle size={20} className="spin" /> Loading agents…</div>
      ) : !state ? (
        <div className="panel">
          <div className="row" style={{ gap: 10 }}>
            <span>Could not load agent settings.</span>
            <button className="btn btn-secondary btn-sm" onClick={() => void load()}>Retry</button>
          </div>
        </div>
      ) : (
        <>
          <section className="panel agent-builtin-card">
            <div className="panel-head">
              <h2 className="panel-title"><Bot size={19} /> MashForge built-in agent {defaultAgentId === "builtin" && <span className="pill pill-green">Default</span>}</h2>
              <div className="agent-card-actions">
                {defaultAgentId !== "builtin" && (
                  <button className="btn btn-secondary btn-sm" onClick={() => void setDefault("builtin")} disabled={busy === "default-builtin"}>
                    <CheckCircle2 size={13} /> Set default
                  </button>
                )}
                <button className="btn btn-secondary btn-sm" onClick={() => navigate("/settings?tab=ai")}>
                  <Wrench size={13} /> Configure providers
                </button>
              </div>
            </div>
            <p className="muted">Uses your configured OpenAI, Anthropic, Ollama, LM Studio, or OpenAI-compatible provider with MashForge's tool loop. It receives the same MashForge Task Contract as every external agent. Provider failures report quota, auth, model, timeout, or context errors and never switch providers silently.</p>
            <CapabilityChips capabilities={state!.builtin.capabilities} />
          </section>

          <section className="panel v13-copy-agent-card">
            <div className="panel-head">
              <h2 className="panel-title"><FileCode2 size={19} /> Copy to Agent <span className="pill pill-blue">No installation required</span></h2>
              <div className="agent-card-actions">
                <button className="btn btn-primary btn-sm" onClick={() => navigate("/agent-bridge")}>
                  <FileCode2 size={13} /> Open Copy to Agent
                </button>
              </div>
            </div>
            <p className="muted">Works with any coding agent, local model, or chat assistant. MashForge writes a portable package with plain Markdown instructions, project context, and files; you import the returned files for review, selective accept, and rollback. No plugin, MCP server, account, API key, or special agent installation is needed.</p>
            <div className="v12-chip-row">
              {["Researcher", "Designer", "Developer", "Tester", "Reviewer"].map((role) => <span className="pill pill-muted" key={role}>{role}</span>)}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title"><Cpu size={18} /> Detected on this PC</h2>
              <span className="pill pill-blue">{detected.filter((item) => item.found).length} found</span>
            </div>
            <div className="detected-agent-grid">
              {detected.map((item) => (
                <div className={classNames("detected-agent-card", !item.found && "missing")} key={item.kind}>
                  <div className="row-between">
                    <strong>{item.priority && item.priority <= 4 ? `${item.priority}. ` : ""}{item.name}</strong>
                    <div className="agent-run-badges">
                      {item.integration && <span className="pill pill-muted">{INTEGRATION_LABELS[item.integration] || item.integration}</span>}
                      <span className={classNames("pill", providerStatusClass(item.providerStatus))}>{item.providerStatus || (item.found ? "Found" : "Not installed")}</span>
                    </div>
                  </div>
                  <div className="muted small mono">{item.executable || (item.integration === "api" ? "Official REST API" : "Not on PATH")}</div>
                  {item.version && <div className="muted small">Version: {item.version}</div>}
                  <div className="muted small">Instruction file: <code>{item.instructionFile}</code></div>
                  <CapabilityChips capabilities={item.capabilities} />
                  {item.notes.map((note) => <div key={note} className="muted small">• {note}</div>)}
                  <div className="agent-card-actions">
                    {(item.found || item.integration === "copy-to-agent" || item.integration === "cli-interactive" || item.integration === "desktop") && !configuredKinds.has(item.kind) && (
                      <button className="btn btn-primary btn-sm" onClick={() => openCreate(item)}>
                        <Plus size={13} /> Add {item.name}
                      </button>
                    )}
                    {configuredKinds.has(item.kind) && <span className="pill pill-green">Configured below</span>}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title"><Terminal size={18} /> Connected external agents</h2>
              <span className="pill pill-blue">{agents.length}</span>
            </div>
            {agents.length === 0 ? (
              <div className="empty-inline">
                <p>No external agents configured yet. Add a detected CLI or a custom executable. MashForge will not run an unknown executable until you approve it.</p>
                <button className="btn btn-primary btn-sm" onClick={() => openCreate()}><Plus size={14} /> Add external agent</button>
              </div>
            ) : (
              <div className="agent-list">
                {agents.map((agent) => (
                  <article className="agent-card" key={agent.id}>
                    <div className="agent-card-head">
                      <div>
                        <div className="agent-card-title">
                          {agent.name}
                          <span className="pill pill-blue">{KIND_OPTIONS.find((item) => item.value === agent.kind)?.label || agent.kind}</span>
                          {agent.integration && <span className="pill pill-muted">{INTEGRATION_LABELS[agent.integration] || agent.integration}</span>}
                          {agent.providerStatus && <span className={classNames("pill", providerStatusClass(agent.providerStatus))}>{agent.providerStatus}</span>}
                          {defaultAgentId === agent.id && <span className="pill pill-green">Default</span>}
                          {agent.approved ? <span className="pill pill-green"><ShieldCheck size={12} /> Approved</span> : <span className="pill pill-gold"><AlertTriangle size={12} /> Needs approval</span>}
                          {!agent.enabled && <span className="pill pill-muted">Disabled</span>}
                        </div>
                        <div className="muted small mono">{agent.executable || (agent.integration === "api" ? "Official Capy API" : "No executable required")}</div>
                      </div>
                      <div className="agent-card-actions">
                        {defaultAgentId !== agent.id && (
                          <button className="btn btn-secondary btn-sm" onClick={() => void setDefault(agent.id)} disabled={busy === `default-${agent.id}`}>
                            <CheckCircle2 size={13} /> Set default
                          </button>
                        )}
                        <button className="btn btn-secondary btn-sm" onClick={() => setApproval(agent)}>
                          <ShieldCheck size={13} /> {agent.approved ? "Re-approve" : "Approve"}
                        </button>
                        <button className="btn btn-secondary btn-sm" onClick={() => void testAgent(agent)} disabled={busy === `test-${agent.id}`}>
                          {busy === `test-${agent.id}` ? <span className="btn-spinner" /> : <Play size={13} />} Test
                        </button>
                        {(agent.integration === "copy-to-agent" || agent.integration === "cli-interactive" || agent.integration === "desktop") && (
                          <button className="btn btn-primary btn-sm" onClick={() => openCopyTask(agent)}>
                            <FileCode2 size={13} /> Copy to Agent
                          </button>
                        )}
                        <button className="btn btn-secondary btn-sm" onClick={() => openAcceptance(agent)}>
                          <CheckCircle2 size={13} /> Status
                        </button>
                        <button className="btn btn-secondary btn-sm" onClick={() => openEdit(agent)}><Wrench size={13} /> Edit</button>
                        <button className="btn btn-ghost btn-sm btn-icon" onClick={() => void removeAgent(agent)} title="Delete agent"><Trash2 size={14} /></button>
                      </div>
                    </div>
                    <div className="agent-card-meta">
                      {agent.argsTemplate.length > 0 && <span><strong>Args:</strong> <code>{agent.argsTemplate.join(" ")}</code></span>}
                      <span><strong>Instructions:</strong> <code>{agent.instructionFile || agent.instructionStyle}</code></span>
                      {agent.lastTest?.models && agent.lastTest.models.length > 0 ? (
                        <span>
                          <strong>Model:</strong>{" "}
                          <select value={agent.model || ""} onChange={(e) => void updateModel(agent, e.target.value)} disabled={busy === `model-${agent.id}`}>
                            <option value="">Default{agent.lastTest.defaultModel ? ` (${agent.lastTest.defaultModel})` : ""}</option>
                            {agent.lastTest.models.map((model) => <option key={model} value={model}>{model}</option>)}
                          </select>
                        </span>
                      ) : agent.model ? (
                        <span><strong>Model:</strong> {agent.model}</span>
                      ) : null}
                      {agent.provider && <span><strong>Provider:</strong> {agent.provider}</span>}
                      {agent.workingDir && <span><strong>Working dir:</strong> {agent.workingDir}</span>}
                      {agent.kind === "capy" && <span><strong>API key:</strong> {agent.env?.CAPY_API_KEY ? "configured" : "missing"}</span>}
                      {agent.kind === "deepai-code" && <span><strong>Auth:</strong> DeepAI Code desktop/CLI account</span>}
                      {agent.integration === "copy-to-agent" && <span><strong>Automation:</strong> Copy to Agent only</span>}
                      {agent.integration === "cli-interactive" && <span><strong>Automation:</strong> Interactive CLI + Copy to Agent</span>}
                      {agent.integration === "desktop" && <span><strong>Automation:</strong> FreeCode Desktop automation + Copy to Agent</span>}
                    </div>
                    <div className="agent-permissions">
                      <span className={classNames("pill", agent.permissions.fileAccess ? "pill-green" : "pill-muted")}>Project files: {agent.permissions.fileAccess ? "allowed" : "not granted"}</span>
                      <span className={classNames("pill", agent.permissions.shell ? "pill-green" : "pill-muted")}>Shell: {agent.permissions.shell ? "allowed" : "not granted"}</span>
                      {agent.approvedAt && <span className="muted small">Approved {timeAgo(agent.approvedAt)}</span>}
                    </div>
                    <CapabilityChips capabilities={{ ...DEFAULT_CAPS, ...(agent.capabilities || {}) }} />
                    {agent.lastTest && (
                      <div className={classNames("agent-test-result", agent.lastTest.ok ? "ok" : "warn")}>
                        {agent.lastTest.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                        <span>{agent.lastTest.message}</span>
                        <span className="muted small">{timeAgo(agent.lastTest.at)}</span>
                      </div>
                    )}
                    {testResult?.id === agent.id && (
                      <div className={classNames("agent-test-result", testResult.ok ? "ok" : "warn")}>
                        {testResult.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />} {testResult.message}
                      </div>
                    )}
                    {agent.acceptance && (
                      <div className="muted small">
                        <strong>Acceptance ({agent.acceptance.status}):</strong> {agent.acceptance.evidence.length > 0 ? agent.acceptance.evidence.join(" · ") : "no evidence recorded"}
                        {agent.acceptance.notes ? ` — ${agent.acceptance.notes}` : ""}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title"><FileCode2 size={18} /> Project assignments</h2>
              <span className="muted small">Give different projects different agents.</span>
            </div>
            {projects.length === 0 ? (
              <div className="empty-inline"><p>No mod projects yet. Create one from the Game Library or Create page, then assign an agent here or in the project workspace.</p></div>
            ) : (
              <div className="assignment-list">
                {projects.map((project) => {
                  const assigned = assignments[project.id] || defaultAgentId;
                  return (
                    <div className="assignment-row" key={project.id}>
                      <div className="grow">
                        <strong>{project.name}</strong>
                        <div className="muted small">{project.gameSlug} · {project.status}</div>
                      </div>
                      <select value={assigned} onChange={(e) => void assign(project.id, e.target.value)} disabled={busy === `assign-${project.id}`}>
                        <option value="builtin">MashForge built-in</option>
                        {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                      </select>
                      <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/projects/${project.id}`)}><ExternalLink size={13} /> Open</button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title"><LoaderCircle size={18} /> Agent runs</h2>
              <span className="pill pill-blue">{runs.length}</span>
            </div>
            {runs.length === 0 ? (
              <div className="empty-inline"><p>No agent runs yet. Start a run from a project workspace.</p></div>
            ) : (
              <div className="agent-run-list">
                {runs.slice(0, 20).map((run) => (
                  <article className="agent-run-card" key={run.id}>
                    <div className="row-between">
                      <div>
                        <strong>{run.providerName}</strong>
                        <span className="muted small"> · {projectName(run.projectId)} · {timeAgo(run.createdAt)}</span>
                      </div>
                      <div className="agent-run-badges">
                        {run.role && <span className="pill pill-muted">{run.role}</span>}
                        <span className={classNames("pill", run.status === "completed" ? "pill-green" : run.status === "failed" ? "pill-red" : run.status === "cancelled" ? "pill-muted" : "pill-blue")}>{run.status}</span>
                        {run.fallbackUsed && <span className="pill pill-gold">fallback: {run.fallbackProviderName || run.fallbackProviderId}</span>}
                        {run.external && run.reviewStatus && <span className={classNames("pill", run.reviewStatus === "accepted" ? "pill-green" : run.reviewStatus === "rejected" ? "pill-red" : "pill-gold")}>review: {run.reviewStatus}</span>}
                      </div>
                    </div>
                    <div className="agent-run-prompt">{run.prompt}</div>
                    {run.filesChanged.length > 0 && (
                      <div className="agent-run-files">
                        <strong>Changed files:</strong> {run.filesChanged.slice(0, 8).join(", ")}{run.filesChanged.length > 8 ? ` +${run.filesChanged.length - 8} more` : ""}
                      </div>
                    )}
                    {run.error && (
                      <div className="warn-text">
                        <AlertTriangle size={13} /> {run.error}
                        {run.errorKind && <span className="muted small"> · {run.errorKind}{run.errorCode ? ` (${run.errorCode})` : ""}</span>}
                      </div>
                    )}
                    {run.suggestion && <div className="muted small">{run.suggestion}</div>}
                    {run.summary && <div className="muted small">{run.summary.slice(0, 300)}</div>}
                    <div className="agent-run-actions">
                      {(run.status === "queued" || run.status === "running") && (
                        <button className="btn btn-secondary btn-sm" onClick={() => void cancelRun(run)} disabled={busy === `cancel-${run.id}`}>
                          <Square size={12} /> Cancel
                        </button>
                      )}
                      {run.external && run.status === "completed" && run.reviewStatus === "pending" && (
                        <>
                          <button className="btn btn-primary btn-sm" onClick={() => void reviewRun(run, "accept")} disabled={busy === `review-${run.id}`}>
                            <CheckCircle2 size={13} /> Accept changes
                          </button>
                          <button className="btn btn-danger btn-sm" onClick={() => void reviewRun(run, "reject")} disabled={busy === `review-${run.id}`}>
                            <RotateCcw size={13} /> Reject & roll back
                          </button>
                        </>
                      )}
                      <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/projects/${run.projectId}`)}>
                        <FolderOpen size={13} /> Open project
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={<><Bot size={20} /> {form.id ? "Edit external agent" : "Add external agent"}</>}
        subtitle="MashForge writes the shared task contract in the format this agent expects, runs the executable inside the project folder, streams output, snapshots before the run, and lets you review or roll back changes."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setFormOpen(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void saveAgent()} disabled={busy === "save-agent"}>
              {busy === "save-agent" ? <span className="btn-spinner" /> : <Save size={15} />} Save agent
            </button>
          </>
        }
      >
        <div className="form-grid two-col">
          <label className="field">
            <span>Agent type</span>
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as AgentFormState["kind"] })}>
              {KIND_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Display name</span>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="My agent" />
          </label>
          <label className="field span-2">
            <span>Executable or CLI path {requiresExecutable(form.kind) ? "(required)" : "(not required for this provider)"}</span>
            <input
              value={form.executable}
              onChange={(e) => setForm({ ...form, executable: e.target.value })}
              placeholder={form.kind === "capy" ? "Not used — Capy uses the official REST API" : form.kind === "freecode" ? "Optional — FreeCode Desktop path for detection" : form.kind === "freebuff" ? "Optional — Freebuff CLI path for detection" : "C:\\Users\\you\\AppData\\Roaming\\npm\\codex.cmd or an absolute path"}
            />
          </label>
          <label className="field span-2">
            <span>Arguments template (one argument per line; placeholders: {"{prompt}"}, {"{promptFile}"}, {"{contractFile}"}, {"{projectDir}"}, {"{model}"}, {"{provider}"})</span>
            <textarea rows={4} value={form.argsTemplate} onChange={(e) => setForm({ ...form, argsTemplate: e.target.value })} />
          </label>
          <label className="field">
            <span>Instruction style</span>
            <select value={form.instructionStyle} onChange={(e) => setForm({ ...form, instructionStyle: e.target.value as AgentFormState["instructionStyle"] })}>
              {STYLE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Instruction file override (optional)</span>
            <input value={form.instructionFile} onChange={(e) => setForm({ ...form, instructionFile: e.target.value })} placeholder="AGENTS.md" />
          </label>
          <label className="field">
            <span>Working directory (optional)</span>
            <input value={form.workingDir} onChange={(e) => setForm({ ...form, workingDir: e.target.value })} placeholder="Defaults to the project folder" />
          </label>
          <label className="field">
            <span>Model (optional)</span>
            <input value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="Agent-specific model name" />
          </label>
          <label className="field">
            <span>Provider (optional)</span>
            <input value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} placeholder="Agent-specific provider name" />
          </label>
          <label className="field">
            <span>Environment variables (KEY=value per line; values are masked after saving)</span>
            <textarea
              rows={3}
              value={form.env}
              onChange={(e) => setForm({ ...form, env: e.target.value })}
              placeholder={form.kind === "capy" ? "CAPY_API_KEY=... (device mode also needs CAPY_DEVICE_ID and CAPY_PROJECT_ID)" : "OPENAI_API_KEY=... (stored locally, never written to instructions or logs)"}
            />
          </label>
          <div className="muted small span-2">
            {form.kind === "capy" && "Capy is the primary provider. It uses the official REST API with an organization-scoped API key. Without CAPY_API_KEY the provider remains BLOCKED and cannot be marked ACCEPTED. Device mode also needs CAPY_DEVICE_ID, CAPY_PROJECT_ID, and a linked folder on the paired device."}
            {form.kind === "deepai-code" && "DeepAI Code is the secondary provider. It runs the installed DeepAI Code CLI using the signed-in desktop/CLI account; MashForge does not store a DeepAI API key."}
            {form.kind === "freecode" && "FreeCode is the third provider. MashForge automates the signed-in FreeCode Desktop app through its bundled preload API in an isolated FreeCode home, and keeps Copy to Agent as a fallback."}
            {form.kind === "freebuff" && "Freebuff is the fourth provider. MashForge drives the installed Freebuff CLI through its interactive prompt in the project directory, and keeps Copy to Agent as a fallback."}
          </div>
          <div className="field span-2">
            <span>Capabilities</span>
            <div className="capability-toggle-grid">
              {CAPABILITY_LABELS.map(({ key, label }) => (
                <label key={key} className="checkbox-row">
                  <input type="checkbox" checked={form.capabilities[key]} onChange={(e) => setForm({ ...form, capabilities: { ...form.capabilities, [key]: e.target.checked } })} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>
          <label className="checkbox-row span-2">
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
            <span>Enabled</span>
          </label>
        </div>
      </Modal>

      <Modal
        open={Boolean(approval)}
        onClose={() => setApproval(null)}
        title={<><ShieldCheck size={20} /> Approve {approval?.name}</>}
        subtitle={approval && requiresExecutable(approval.kind)
          ? "Approval records the executable path and SHA-256 hash. MashForge will refuse to run this agent if the executable changes. Only approve an executable you trust."
          : "Approval records project file and shell permissions for this provider. API keys stay masked and are never written to task packages or logs."}
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setApproval(null)}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void approve()} disabled={busy === "approve" || !approveFile}>
              {busy === "approve" ? <span className="btn-spinner" /> : <ShieldCheck size={15} />} Approve {approval && requiresExecutable(approval.kind) ? "executable" : "provider"}
            </button>
          </>
        }
      >
        <div className="approval-box">
          <div className="mono small">{approval?.executable || "No executable — API or Copy to Agent provider"}</div>
          <label className="checkbox-row">
            <input type="checkbox" checked={approveFile} onChange={(e) => setApproveFile(e.target.checked)} />
            <span>Grant access to this project's files (required)</span>
          </label>
          <label className="checkbox-row">
            <input type="checkbox" checked={approveShell} onChange={(e) => setApproveShell(e.target.checked)} />
            <span>Grant shell command access (required for agents with shell capability)</span>
          </label>
          <div className="upload-alert warn"><AlertTriangle size={15} /><div>Without shell access, MashForge refuses to run agents that declare shell capability. This is intentional: the approval is the permission gate.</div></div>
        </div>
      </Modal>

      <Modal
        open={Boolean(copyAgent)}
        onClose={() => setCopyAgent(null)}
        title={<><FileCode2 size={20} /> Copy to Agent · {copyAgent?.name}</>}
        subtitle="Creates a portable package for this provider. Run the package in the provider's own app, then import the returned files in Copy to Agent for diff review, selective acceptance, and rollback."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setCopyAgent(null)}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void createCopyTask()} disabled={busy === "copy-task" || !copyProjectId || !copyPrompt.trim()}>
              {busy === "copy-task" ? <span className="btn-spinner" /> : <FileCode2 size={15} />} Create package
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label className="field">
            <span>Project</span>
            <select value={copyProjectId} onChange={(e) => setCopyProjectId(e.target.value)}>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Task prompt</span>
            <textarea rows={5} value={copyPrompt} onChange={(e) => setCopyPrompt(e.target.value)} placeholder="Describe the bug fix, feature, or review you want this provider to perform." />
          </label>
          <div className="muted small">
            {copyAgent?.kind === "freecode" && "FreeCode Desktop automation is available from the provider card; Copy to Agent remains available as a fallback."}
            {copyAgent?.kind === "freebuff" && "Freebuff CLI automation is available from the provider card; Copy to Agent remains available as a fallback."}
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(acceptanceAgent)}
        onClose={() => setAcceptanceAgent(null)}
        title={<><CheckCircle2 size={20} /> Provider status · {acceptanceAgent?.name}</>}
        subtitle="Record the honest status for this provider. ACCEPTED requires approval, a successful connection test, and real execution evidence; mock results are rejected."
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setAcceptanceAgent(null)}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void recordAcceptance()} disabled={busy === "acceptance"}>
              {busy === "acceptance" ? <span className="btn-spinner" /> : <Save size={15} />} Save status
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label className="field">
            <span>Status</span>
            <select value={acceptStatus} onChange={(e) => setAcceptStatus(e.target.value as AgentProviderStatus)}>
              {PROVIDER_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Evidence (one item per line; real runs only)</span>
            <textarea rows={5} value={acceptEvidence} onChange={(e) => setAcceptEvidence(e.target.value)} placeholder="Real task name, run id, diff summary, and result" />
          </label>
          <label className="field">
            <span>Notes / limitations</span>
            <textarea rows={3} value={acceptNotes} onChange={(e) => setAcceptNotes(e.target.value)} placeholder="Document any unsupported capability or blocker" />
          </label>
        </div>
      </Modal>
    </div>
  );
}
