import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import type {
  AgentBridgeImport,
  AgentBridgeTask,
  AgentRole,
  AgentRun,
  ExternalAgentConfig,
  ModProject,
  Orchestration,
  OrchestrationDetail,
  OrchestrationMergeConflict,
  OrchestrationTask,
  OrchestrationTaskFileDiff,
  Profile,
} from "../../shared/types";
import type { AgentBridgeManager } from "../agentBridge";
import { getAgentRole, isAgentRole } from "./roles";
import { copyDir, listFilesRecursive, pathExists, removeDir, safeJoin } from "../adapters/util";
import { fail, nowIso } from "../http";
import type { ModManager } from "../mods";
import type { Store } from "../store";
import type { WsHub } from "../ws";
import type { ExternalAgentManager } from "./manager";

export interface OrchestratorOptions {
  store: Store;
  hub: WsHub;
  mods: ModManager;
  agents: ExternalAgentManager;
  dataDir: string;
  bridge?: AgentBridgeManager;
}

export interface OrchestrationTaskInput {
  title?: string;
  prompt: string;
  agentId?: string;
  role?: AgentRole;
  mode?: "agent" | "copy-to-agent";
  files?: string[];
}

export interface CreateOrchestrationInput {
  title?: string;
  prompt: string;
  agentId?: string;
  tasks?: OrchestrationTaskInput[];
  autoSplit?: boolean;
  roles?: AgentRole[];
}

export interface MergeOrchestrationInput {
  taskIds?: string[];
  files?: Record<string, string[]>;
  strategy?: "fail-on-conflict" | "last-wins";
}

const MAX_DIFF_BYTES = 200 * 1024;

async function copyProjectFiles(sourceDir: string, targetDir: string): Promise<void> {
  await removeDir(targetDir);
  await fsp.mkdir(targetDir, { recursive: true });
  const files = await listFilesRecursive(sourceDir, 3000);
  for (const rel of files) {
    const src = safeJoin(sourceDir, rel);
    const dst = safeJoin(targetDir, rel);
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    await fsp.copyFile(src, dst);
  }
}

async function fileSignature(root: string, rel: string): Promise<string> {
  try {
    const buffer = await fsp.readFile(safeJoin(root, rel));
    return crypto.createHash("sha256").update(buffer).digest("hex");
  } catch {
    return "missing";
  }
}

async function readDiffText(file: string): Promise<{ text: string | null; binary: boolean; sizeBytes: number }> {
  try {
    const stat = await fsp.stat(file);
    if (stat.size > MAX_DIFF_BYTES) return { text: null, binary: true, sizeBytes: stat.size };
    const buffer = await fsp.readFile(file);
    if (buffer.includes(0)) return { text: null, binary: true, sizeBytes: stat.size };
    return { text: buffer.toString("utf8"), binary: false, sizeBytes: stat.size };
  } catch {
    return { text: null, binary: false, sizeBytes: 0 };
  }
}

async function diffTaskDirs(baseDir: string, workDir: string): Promise<OrchestrationTaskFileDiff[]> {
  const relevant = (rel: string) => rel !== ".mashforge" && !rel.startsWith(".mashforge/");
  const baseFiles = (await listFilesRecursive(baseDir, 3000)).filter(relevant);
  const workFiles = (await listFilesRecursive(workDir, 3000)).filter(relevant);
  const baseSet = new Set(baseFiles);
  const workSet = new Set(workFiles);
  const diffs: OrchestrationTaskFileDiff[] = [];
  for (const rel of workFiles) {
    const current = await readDiffText(safeJoin(workDir, rel));
    if (!baseSet.has(rel)) {
      diffs.push({ path: rel, change: "added", base: null, current: current.text, binary: current.binary, sizeBytes: current.sizeBytes });
      continue;
    }
    const before = await readDiffText(safeJoin(baseDir, rel));
    if ((await fileSignature(baseDir, rel)) !== (await fileSignature(workDir, rel))) {
      diffs.push({ path: rel, change: "modified", base: before.text, current: current.text, binary: current.binary || before.binary, sizeBytes: current.sizeBytes });
    }
  }
  for (const rel of baseFiles) {
    if (workSet.has(rel)) continue;
    const before = await readDiffText(safeJoin(baseDir, rel));
    diffs.push({ path: rel, change: "deleted", base: before.text, current: null, binary: before.binary, sizeBytes: before.sizeBytes });
  }
  return diffs.sort((a, b) => a.path.localeCompare(b.path));
}

export class Orchestrator {
  private readonly store: Store;
  private readonly hub: WsHub;
  private readonly mods: ModManager;
  private readonly agents: ExternalAgentManager;
  private readonly dataDir: string;
  private readonly bridge?: AgentBridgeManager;

  constructor(options: OrchestratorOptions) {
    this.store = options.store;
    this.hub = options.hub;
    this.mods = options.mods;
    this.agents = options.agents;
    this.dataDir = options.dataDir;
    this.bridge = options.bridge;
  }

  private emit(orch: Orchestration): void {
    this.store.scheduleSave();
    this.hub.sendToProfile(orch.profileId, { type: "orchestration:update", orchestration: orch });
  }

  private find(profile: Profile, id: string): Orchestration {
    const orch = this.store.findOrchestration(id);
    if (!orch || orch.profileId !== profile.id) fail(404, "ORCHESTRATION_NOT_FOUND", "Orchestration not found");
    return orch;
  }

  private resolveAgent(profile: Profile, projectId: string, requested?: string): ExternalAgentConfig {
    const agents = this.store.getExternalAgents(profile.id);
    const settings = this.store.getAISettings(profile.id);
    const assignment = this.store.getAgentAssignments(profile.id)[projectId];
    const agentId = requested || assignment || settings.defaultAgentId || "";
    if (!agentId || agentId === "builtin") {
      fail(400, "ORCHESTRATION_EXTERNAL_ONLY", "Multi-agent orchestration requires an approved external agent. Add one in Agent Manager and assign it to the task.");
    }
    const agent = agents.find((item) => item.id === agentId);
    if (!agent) fail(404, "AGENT_NOT_FOUND", `Agent not found: ${agentId}`);
    return agent;
  }

  private defaultTasks(input: CreateOrchestrationInput): OrchestrationTaskInput[] {
    if (input.tasks && input.tasks.length > 0) return input.tasks;
    const prompt = input.prompt.trim();
    if (Array.isArray(input.roles) && input.roles.length > 0) {
      return input.roles.filter(isAgentRole).map((role) => {
        const def = getAgentRole(role);
        return {
          title: def.defaultTaskTitle,
          agentId: input.agentId,
          role,
          prompt: `${def.defaultPrompt}\n\nUser request: ${prompt}`,
        };
      });
    }
    return [
      {
        title: "Inspect and plan",
        agentId: input.agentId,
        role: "researcher",
        prompt: `Inspect the project and write a concise implementation plan to package/ORCHESTRATION_PLAN.md. Do not modify other files. User request: ${prompt}`,
      },
      {
        title: "Implement changes",
        agentId: input.agentId,
        role: "developer",
        prompt: `Implement the requested changes in the project package. User request: ${prompt}`,
      },
      {
        title: "Validate and build",
        agentId: input.agentId,
        role: "tester",
        prompt: `Validate the project and build it. Fix any issues you find. User request: ${prompt}`,
      },
    ];
  }

  async create(profile: Profile, projectId: string, input: CreateOrchestrationInput): Promise<OrchestrationDetail> {
    const project = await this.mods.getProjectDetail(profile, projectId);
    const prompt = input.prompt.trim();
    if (!prompt) fail(400, "INVALID_INPUT", "prompt is required");
    const taskInputs = this.defaultTasks(input);
    if (taskInputs.length > 8) fail(400, "TOO_MANY_TASKS", "An orchestration can have at most 8 tasks");
    const now = nowIso();
    const orchId = crypto.randomUUID();
    const orchDir = path.join(this.dataDir, "orchestrations", profile.id, orchId);
    const tasks: OrchestrationTask[] = [];
    for (const taskInput of taskInputs) {
      const copyMode = taskInput.mode === "copy-to-agent" || taskInput.agentId === "copy-to-agent";
      const agent = copyMode ? null : this.resolveAgent(profile, project.id, taskInput.agentId);
      const role = isAgentRole(taskInput.role) ? taskInput.role : undefined;
      const taskId = crypto.randomUUID();
      const taskDir = path.join(orchDir, taskId);
      tasks.push({
        id: taskId,
        title: (taskInput.title || taskInput.prompt.slice(0, 60)).trim().slice(0, 100),
        prompt: taskInput.prompt.trim(),
        agentId: copyMode ? "copy-to-agent" : agent!.id,
        agentName: copyMode ? "Copy to Agent" : agent!.name,
        status: "queued",
        runId: null,
        workDir: path.join(taskDir, "work"),
        baseDir: path.join(taskDir, "base"),
        filesChanged: [],
        reviewStatus: "pending",
        approvedFiles: [],
        rejectedFiles: [],
        error: null,
        summary: copyMode ? "Waiting for Copy to Agent result import." : null,
        role,
        mode: copyMode ? "copy-to-agent" : "agent",
        bridgeTaskId: null,
        createdAt: now,
        updatedAt: now,
        startedAt: null,
        finishedAt: null,
      });
    }
    const roles = [...new Set(tasks.map((task) => task.role).filter((role): role is AgentRole => Boolean(role)))];
    const orch: Orchestration = {
      id: orchId,
      projectId: project.id,
      profileId: profile.id,
      title: (input.title || prompt.slice(0, 80)).trim().slice(0, 120),
      prompt,
      status: "queued",
      tasks,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
      revisionId: null,
      mergedAt: null,
      integrationNotes: [],
      roles,
    };
    this.store.addOrchestration(orch);
    this.emit(orch);
    let startedAny = false;
    for (const task of tasks) {
      await this.prepareTask(profile, project, orch, task);
      if (task.mode === "copy-to-agent") {
        await this.createBridgeTask(profile, project, orch, task);
      } else {
        startedAny = true;
        this.startTask(profile, project, orch, task);
      }
    }
    orch.status = startedAny ? "running" : "review";
    if (!startedAny) orch.finishedAt = nowIso();
    orch.updatedAt = nowIso();
    this.emit(orch);
    return this.detail(orch);
  }

  private async createBridgeTask(profile: Profile, project: ModProject, orch: Orchestration, task: OrchestrationTask): Promise<void> {
    if (!this.bridge) {
      task.status = "failed";
      task.error = "Agent Bridge is not available in this server.";
      task.finishedAt = nowIso();
      task.updatedAt = nowIso();
      this.emit(orch);
      return;
    }
    try {
      const detail = await this.bridge.createTask(
        profile,
        project.id,
        {
          title: task.title,
          prompt: task.prompt,
          role: task.role,
          mode: "complete",
          includeContext: true,
          agentLabel: "Copy to Agent",
        },
        {
          targetDir: task.workDir,
          sourceDir: task.workDir,
          orchestrationId: orch.id,
          orchestrationTaskId: task.id,
        },
      );
      task.bridgeTaskId = detail.id;
      task.agentName = "Copy to Agent";
      task.summary = "Waiting for Copy to Agent result import.";
      task.updatedAt = nowIso();
      this.emit(orch);
    } catch (err) {
      task.status = "failed";
      task.error = err instanceof Error ? err.message : String(err);
      task.finishedAt = nowIso();
      task.updatedAt = nowIso();
      this.emit(orch);
    }
  }

  async handleBridgeImport(bridgeTask: AgentBridgeTask, importRecord: AgentBridgeImport): Promise<void> {
    if (!bridgeTask.orchestrationId || !bridgeTask.orchestrationTaskId) return;
    const orch = this.store.findOrchestration(bridgeTask.orchestrationId);
    if (!orch) return;
    const task = orch.tasks.find((item) => item.id === bridgeTask.orchestrationTaskId);
    if (!task) return;
    task.status = "completed";
    task.filesChanged = [...importRecord.acceptedFiles];
    task.summary =
      importRecord.summary ||
      importRecord.reportText?.slice(0, 1000) ||
      `Imported ${importRecord.acceptedFiles.length} file${importRecord.acceptedFiles.length === 1 ? "" : "s"} via Copy to Agent.`;
    task.error = null;
    task.finishedAt = nowIso();
    task.updatedAt = nowIso();
    task.reviewStatus = "pending";
    task.approvedFiles = [];
    task.rejectedFiles = [];
    orch.status = "review";
    orch.finishedAt = nowIso();
    orch.updatedAt = nowIso();
    orch.integrationNotes.push(`Copy to Agent task "${task.title}" returned ${importRecord.acceptedFiles.length} file(s).`);
    this.emit(orch);
  }

  private async prepareTask(profile: Profile, project: ModProject, orch: Orchestration, task: OrchestrationTask): Promise<void> {
    await copyProjectFiles(project.dir, task.baseDir);
    await copyProjectFiles(task.baseDir, task.workDir);
  }

  private startTask(profile: Profile, project: ModProject, orch: Orchestration, task: OrchestrationTask): void {
    const agent = this.store.getExternalAgents(profile.id).find((item) => item.id === task.agentId);
    if (!agent) {
      task.status = "failed";
      task.error = "Assigned agent no longer exists.";
      task.finishedAt = nowIso();
      task.updatedAt = nowIso();
      this.emit(orch);
      return;
    }
    task.status = "running";
    task.startedAt = nowIso();
    task.updatedAt = nowIso();
    task.error = null;
    task.summary = null;
    task.filesChanged = [];
    task.reviewStatus = "pending";
    task.approvedFiles = [];
    task.rejectedFiles = [];
    this.emit(orch);
    void this.agents
      .startExternalRun(profile, project, agent, task.prompt, {
        workDir: task.workDir,
        diffBaseDir: task.baseDir,
        orchestrationId: orch.id,
        taskId: task.id,
        skipSnapshot: true,
        onFinished: async (run: AgentRun) => {
          task.runId = run.id;
          task.filesChanged = [...run.filesChanged];
          task.summary = run.summary ?? null;
          task.error = run.error ?? null;
          task.finishedAt = nowIso();
          task.updatedAt = nowIso();
          if (run.status === "completed") {
            task.status = "completed";
            task.reviewStatus = "pending";
          } else if (run.status === "cancelled") {
            task.status = "cancelled";
          } else {
            task.status = "failed";
          }
          const active = orch.tasks.some((item) => item.status === "queued" || item.status === "running");
          if (active) orch.status = "running";
          else if (orch.tasks.some((item) => item.status === "completed")) orch.status = "review";
          else if (orch.tasks.every((item) => item.status === "cancelled")) orch.status = "cancelled";
          else orch.status = "failed";
          if (!active) orch.finishedAt = nowIso();
          orch.updatedAt = nowIso();
          this.emit(orch);
          try {
            const auditSource = safeJoin(task.workDir, path.posix.join(".mashforge", "agents", run.id));
            const auditTarget = safeJoin(project.dir, path.posix.join(".mashforge", "orchestrations", orch.id, task.id));
            if (await pathExists(auditSource)) {
              await removeDir(auditTarget);
              await copyDir(auditSource, auditTarget);
            }
          } catch {
            // audit copy is best effort
          }
          this.emit(orch);
        },
      })
      .then((run) => {
        task.runId = run.id;
        task.updatedAt = nowIso();
        this.emit(orch);
      })
      .catch((err) => {
        task.status = "failed";
        task.error = err instanceof Error ? err.message : String(err);
        task.finishedAt = nowIso();
        task.updatedAt = nowIso();
        const active = orch.tasks.some((item) => item.status === "queued" || item.status === "running");
        if (!active) {
          orch.status = orch.tasks.some((item) => item.status === "completed") ? "review" : "failed";
          orch.finishedAt = nowIso();
        }
        orch.updatedAt = nowIso();
        this.emit(orch);
      });
  }

  list(profile: Profile, projectId?: string): Orchestration[] {
    return this.store
      .getOrchestrations(profile.id, projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async detail(orch: Orchestration): Promise<OrchestrationDetail> {
    const diffs: Record<string, OrchestrationTaskFileDiff[]> = {};
    for (const task of orch.tasks) {
      diffs[task.id] = await diffTaskDirs(task.baseDir, task.workDir);
    }
    const mergeConflicts: OrchestrationMergeConflict[] = [];
    const accepted = orch.tasks.filter((task) => task.status === "completed" && (task.reviewStatus === "accepted" || task.reviewStatus === "partial"));
    const byPath = new Map<string, { task: OrchestrationTask; signature: string }[]>();
    for (const task of accepted) {
      const selected = task.approvedFiles.length > 0 ? task.approvedFiles : task.filesChanged;
      for (const rel of selected) {
        const signature = await fileSignature(task.workDir, rel);
        byPath.set(rel, [...(byPath.get(rel) || []), { task, signature }]);
      }
    }
    for (const [rel, entries] of byPath) {
      if (entries.length < 2) continue;
      const signatures = new Set(entries.map((entry) => entry.signature));
      if (signatures.size > 1) {
        mergeConflicts.push({
          path: rel,
          taskIds: entries.map((entry) => entry.task.id),
          taskTitles: entries.map((entry) => entry.task.title),
        });
      }
    }
    return { ...orch, diffs, mergeConflicts };
  }

  async get(profile: Profile, id: string): Promise<OrchestrationDetail> {
    return this.detail(this.find(profile, id));
  }

  async reviewTask(
    profile: Profile,
    orchId: string,
    taskId: string,
    action: "accept" | "reject",
    files?: string[],
  ): Promise<OrchestrationDetail> {
    const orch = this.find(profile, orchId);
    const task = orch.tasks.find((item) => item.id === taskId);
    if (!task) fail(404, "TASK_NOT_FOUND", "Orchestration task not found");
    if (task.status !== "completed") fail(400, "TASK_NOT_COMPLETED", "Only completed tasks can be reviewed");
    if (action === "reject") {
      task.reviewStatus = "rejected";
      task.approvedFiles = [];
      task.rejectedFiles = [...task.filesChanged];
      task.status = "rejected";
    } else {
      const requested = files ? files.filter((file) => task.filesChanged.includes(file)) : task.filesChanged;
      task.approvedFiles = [...new Set(requested)];
      task.rejectedFiles = task.filesChanged.filter((file) => !task.approvedFiles.includes(file));
      task.reviewStatus = task.rejectedFiles.length > 0 ? "partial" : "accepted";
    }
    task.updatedAt = nowIso();
    orch.updatedAt = nowIso();
    this.emit(orch);
    return this.detail(orch);
  }

  async merge(profile: Profile, orchId: string, input: MergeOrchestrationInput = {}): Promise<OrchestrationDetail> {
    const orch = this.find(profile, orchId);
    const project = await this.mods.getProjectDetail(profile, orch.projectId);
    const eligible = orch.tasks.filter(
      (task) =>
        task.status === "completed" &&
        (task.reviewStatus === "accepted" || task.reviewStatus === "partial") &&
        (!input.taskIds || input.taskIds.includes(task.id)),
    );
    if (eligible.length === 0) fail(400, "NOTHING_TO_MERGE", "Accept at least one completed task before merging.");
    const selections = new Map<string, string[]>();
    for (const task of eligible) {
      const selected = (input.files?.[task.id] ?? task.approvedFiles).filter((file) => task.filesChanged.includes(file));
      if (selected.length > 0) selections.set(task.id, selected);
    }
    if (selections.size === 0) fail(400, "NOTHING_TO_MERGE", "No approved files are selected for merge.");
    const byPath = new Map<string, { task: OrchestrationTask; signature: string }[]>();
    for (const task of eligible) {
      for (const rel of selections.get(task.id) || []) {
        const signature = await fileSignature(task.workDir, rel);
        byPath.set(rel, [...(byPath.get(rel) || []), { task, signature }]);
      }
    }
    const conflicts: OrchestrationMergeConflict[] = [];
    for (const [rel, entries] of byPath) {
      if (entries.length < 2) continue;
      if (new Set(entries.map((entry) => entry.signature)).size > 1) {
        conflicts.push({ path: rel, taskIds: entries.map((entry) => entry.task.id), taskTitles: entries.map((entry) => entry.task.title) });
      }
    }
    if (conflicts.length > 0 && (input.strategy ?? "fail-on-conflict") === "fail-on-conflict") {
      fail(409, "MERGE_CONFLICT", `Tasks changed the same files differently: ${conflicts.map((item) => item.path).join(", ")}. Reject one version or merge with last-wins.`);
    }
    const revision = await this.mods.snapshotProject(project, `Before multi-agent merge: ${orch.title}`, orch.id);
    orch.revisionId = revision.id;
    const applied: string[] = [];
    for (const [rel, entries] of byPath) {
      const chosen = entries[entries.length - 1];
      const target = safeJoin(project.dir, rel);
      if (chosen.signature === "missing") {
        await fsp.rm(target, { force: true }).catch(() => undefined);
      } else {
        const source = safeJoin(chosen.task.workDir, rel);
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.copyFile(source, target);
      }
      applied.push(rel);
    }
    for (const task of eligible) {
      if ((selections.get(task.id) || []).length > 0) {
        task.status = "merged";
        task.updatedAt = nowIso();
      }
    }
    const refreshed = await this.mods.getProjectDetail(profile, project.id);
    refreshed.status = "draft";
    refreshed.updatedAt = nowIso();
    orch.status = "completed";
    orch.mergedAt = nowIso();
    orch.updatedAt = nowIso();
    orch.integrationNotes.push(`Merged ${applied.length} file${applied.length === 1 ? "" : "s"} from ${selections.size} task${selections.size === 1 ? "" : "s"}.`);
    this.emit(orch);
    return this.detail(orch);
  }

  async rollback(profile: Profile, orchId: string): Promise<OrchestrationDetail> {
    const orch = this.find(profile, orchId);
    if (!orch.revisionId) fail(400, "NO_MERGE_REVISION", "This orchestration has not been merged yet.");
    await this.mods.rollbackRevision(profile, orch.projectId, orch.revisionId);
    for (const task of orch.tasks) {
      if (task.status === "merged") {
        task.status = "completed";
        task.reviewStatus = "pending";
        task.approvedFiles = [];
        task.rejectedFiles = [];
        task.updatedAt = nowIso();
      }
    }
    orch.status = "review";
    orch.mergedAt = null;
    orch.revisionId = null;
    orch.updatedAt = nowIso();
    orch.integrationNotes.push("Rolled back the merged changes to the pre-merge snapshot.");
    this.emit(orch);
    return this.detail(orch);
  }

  async retryTask(profile: Profile, orchId: string, taskId: string): Promise<OrchestrationDetail> {
    const orch = this.find(profile, orchId);
    const task = orch.tasks.find((item) => item.id === taskId);
    if (!task) fail(404, "TASK_NOT_FOUND", "Orchestration task not found");
    if (task.status === "running" || task.status === "queued") fail(409, "TASK_RUNNING", "This task is still running.");
    const project = await this.mods.getProjectDetail(profile, orch.projectId);
    await copyProjectFiles(task.baseDir, task.workDir);
    task.status = "queued";
    task.runId = null;
    task.filesChanged = [];
    task.reviewStatus = "pending";
    task.approvedFiles = [];
    task.rejectedFiles = [];
    task.error = null;
    task.summary = task.mode === "copy-to-agent" ? "Waiting for Copy to Agent result import." : null;
    task.finishedAt = null;
    task.updatedAt = nowIso();
    if (task.mode === "copy-to-agent") {
      orch.status = "review";
      orch.finishedAt = null;
      orch.updatedAt = nowIso();
      this.emit(orch);
      if (task.bridgeTaskId && this.bridge) {
        try {
          await this.bridge.regenerateTask(profile, task.bridgeTaskId);
          return this.detail(orch);
        } catch {
          task.bridgeTaskId = null;
        }
      }
      await this.createBridgeTask(profile, project, orch, task);
      return this.detail(orch);
    }
    orch.status = "running";
    orch.finishedAt = null;
    orch.updatedAt = nowIso();
    this.emit(orch);
    this.startTask(profile, project, orch, task);
    return this.detail(orch);
  }

  async ensureBridgeTask(profile: Profile, orchId: string, taskId: string): Promise<OrchestrationDetail> {
    const orch = this.find(profile, orchId);
    const task = orch.tasks.find((item) => item.id === taskId);
    if (!task) fail(404, "TASK_NOT_FOUND", "Orchestration task not found");
    if (task.status === "running") fail(409, "TASK_RUNNING", "This task is still running.");
    const project = await this.mods.getProjectDetail(profile, orch.projectId);
    if (task.mode !== "copy-to-agent") {
      task.mode = "copy-to-agent";
      task.agentId = "copy-to-agent";
      task.agentName = "Copy to Agent";
      task.runId = null;
    }
    if (!(await pathExists(task.baseDir))) await this.prepareTask(profile, project, orch, task);
    if (task.bridgeTaskId && this.bridge) {
      try {
        await this.bridge.regenerateTask(profile, task.bridgeTaskId);
        task.status = "queued";
        task.summary = "Waiting for Copy to Agent result import.";
        task.updatedAt = nowIso();
        orch.status = "review";
        orch.updatedAt = nowIso();
        this.emit(orch);
        return this.detail(orch);
      } catch {
        task.bridgeTaskId = null;
      }
    }
    task.status = "queued";
    task.summary = "Waiting for Copy to Agent result import.";
    task.updatedAt = nowIso();
    await this.createBridgeTask(profile, project, orch, task);
    orch.status = "review";
    orch.updatedAt = nowIso();
    this.emit(orch);
    return this.detail(orch);
  }

  async cancel(profile: Profile, orchId: string): Promise<OrchestrationDetail> {
    const orch = this.find(profile, orchId);
    for (const task of orch.tasks) {
      if (task.status !== "running" && task.status !== "queued") continue;
      if (task.runId) {
        try {
          this.agents.cancelRun(profile, task.runId);
        } catch {
          // task may not have started yet
        }
      }
      task.status = "cancelled";
      task.finishedAt = nowIso();
      task.updatedAt = nowIso();
    }
    orch.status = "cancelled";
    orch.finishedAt = nowIso();
    orch.updatedAt = nowIso();
    this.emit(orch);
    return this.detail(orch);
  }
}
