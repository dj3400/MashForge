import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import type {
  Game,
  LaunchResult,
  ModInstallRecord,
  ModProject,
  Profile,
  VerificationManualInput,
  VerificationReport,
  VerificationRunInput,
  VerificationStage,
  VerificationStageResult,
  VerificationStageStatus,
} from "../shared/types";
import { getAdapterForProject } from "./adapters";
import { listFilesRecursive, pathExists, safeJoin } from "./adapters/util";
import { isExecutableName, suspiciousReasons } from "./agentBridge";
import { fail, nowIso } from "./http";
import type { ModManager } from "./mods";
import type { Store } from "./store";
import type { WsHub } from "./ws";

export interface VerificationOptions {
  store: Store;
  mods: ModManager;
  dataDir: string;
  hub?: WsHub;
}

const STAGE_LABELS: Record<VerificationStage, string> = {
  structure: "Project structure and manifest",
  dependencies: "Dependencies",
  build: "Build",
  integrity: "File integrity and safety",
  install: "Installation",
  preserve: "Backup and preservation",
  launch: "Game launch",
  behavior: "In-game behavior",
  uninstall: "Uninstall and restore",
};

const STAGE_ORDER: VerificationStage[] = ["structure", "dependencies", "build", "integrity", "install", "preserve", "launch", "behavior", "uninstall"];

function sha256(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

interface LaunchObservation {
  observed: boolean;
  checkedAt: string;
  waitedMs: number;
  processes: { id: number; name: string; windowTitle: string; path: string }[];
  detail: string;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function queryGameProcesses(game: Game, launch: LaunchResult): Promise<Omit<LaunchObservation, "waitedMs">> {
  if (process.platform !== "win32") {
    return {
      observed: false,
      checkedAt: nowIso(),
      processes: [],
      detail: "Game process observation is implemented for Windows.",
    };
  }
  const pathConditions: string[] = [];
  if (game.installPath && game.installPath !== "Demo library") {
    pathConditions.push(`$_.Path.StartsWith(${psQuote(game.installPath)}, [System.StringComparison]::OrdinalIgnoreCase)`);
  }
  if (game.executablePath) {
    pathConditions.push(`$_.Path.Equals(${psQuote(game.executablePath)}, [System.StringComparison]::OrdinalIgnoreCase)`);
  }
  const directPid = launch.pid && launch.method !== "steam" ? Number(launch.pid) : null;
  if (pathConditions.length === 0 && !directPid) {
    return {
      observed: false,
      checkedAt: nowIso(),
      processes: [],
      detail: "No game install path, executable path, or direct process id was available to observe.",
    };
  }
  const filters: string[] = [];
  if (pathConditions.length > 0) filters.push(`($_.Path -and (${pathConditions.join(" -or ")}))`);
  if (directPid) filters.push(`($_.Id -eq ${directPid})`);
  const script = `$items = Get-Process -ErrorAction SilentlyContinue | Where-Object { ${filters.join(" -or ")} } | Select-Object Id,ProcessName,MainWindowTitle,Path; if ($items) { $items | ConvertTo-Json -Compress }`;
  let stdout = "";
  let stderr = "";
  let failed = false;
  try {
    const res = await execFileAsync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    stdout = res.stdout ?? "";
    stderr = res.stderr ?? "";
  } catch (err) {
    failed = true;
    stderr = err instanceof Error ? err.message : String(err);
  }
  const text = stdout.trim();
  if (!failed && text) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown> | Record<string, unknown>[];
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const processes = list.map((item) => ({
        id: Number(item.Id ?? 0),
        name: String(item.ProcessName ?? ""),
        windowTitle: String(item.MainWindowTitle ?? ""),
        path: String(item.Path ?? ""),
      }));
      if (processes.length > 0) {
        return {
          observed: true,
          checkedAt: nowIso(),
          processes,
          detail: `Observed ${processes.length} game process(es).`,
        };
      }
    } catch {
      // fall through to direct PID check
    }
  }
  if (directPid) {
    try {
      process.kill(directPid, 0);
      return {
        observed: true,
        checkedAt: nowIso(),
        processes: [{ id: directPid, name: path.basename(game.executablePath || "game"), windowTitle: "", path: game.executablePath || "" }],
        detail: `Observed launched process (PID ${directPid}).`,
      };
    } catch {
      // process not running
    }
  }
  return {
    observed: false,
    checkedAt: nowIso(),
    processes: [],
    detail: failed ? (stderr.trim() || "Process observation command failed.") : "No matching game process is currently running.",
  };
}

async function observeGameLaunch(game: Game, launch: LaunchResult, timeoutMs = 12000): Promise<LaunchObservation> {
  const started = Date.now();
  let last = await queryGameProcesses(game, launch);
  while (!last.observed && Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    last = await queryGameProcesses(game, launch);
  }
  return { ...last, waitedMs: Date.now() - started };
}

async function listProjectFiles(root: string, max = 3000): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string, prefix: string): Promise<void> {
    if (out.length >= max) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= max) return;
      if ([".mashforge", "node_modules", ".git", "dist", "__MACOSX"].includes(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, rel);
      else if (entry.isFile()) out.push(rel);
    }
  }
  await walk(root, "");
  return out;
}

function makeStage(
  stage: VerificationStage,
  status: VerificationStageStatus,
  summary: string,
  details: string[] = [],
  automated = true,
  startedAt = nowIso(),
  evidence?: string | null,
): VerificationStageResult {
  return {
    id: crypto.randomUUID(),
    stage,
    label: STAGE_LABELS[stage],
    status,
    summary,
    details,
    automated,
    startedAt,
    finishedAt: nowIso(),
    evidence: evidence ?? null,
  };
}

function computeOverall(stages: VerificationStageResult[]): Pick<VerificationReport, "status" | "summary" | "buildVerified" | "installationVerified" | "launchVerified" | "inGameVerified"> {
  const byStage = new Map(stages.map((stage) => [stage.stage, stage]));
  const buildVerified = byStage.get("build")?.status === "passed";
  const installationVerified = byStage.get("install")?.status === "passed";
  const launchVerified = byStage.get("launch")?.status === "passed";
  const inGameVerified = byStage.get("behavior")?.status === "passed";
  const failed = stages.some((stage) => stage.status === "failed");
  const blocked = stages.some((stage) => stage.status === "blocked");
  let status: VerificationReport["status"];
  if (failed) status = "failed";
  else if (inGameVerified && buildVerified && installationVerified) status = "verified";
  else if (buildVerified || installationVerified || launchVerified || inGameVerified) status = "partial";
  else if (blocked) status = "blocked";
  else status = "not-tested";
  const parts: string[] = [];
  parts.push(`Build ${buildVerified ? "verified" : byStage.get("build")?.status === "blocked" ? "blocked" : byStage.get("build")?.status === "failed" ? "failed" : "not verified"}`);
  parts.push(`installation ${installationVerified ? "verified" : byStage.get("install")?.status === "blocked" ? "blocked" : byStage.get("install")?.status === "failed" ? "failed" : "not verified"}`);
  parts.push(`launch ${launchVerified ? "verified" : byStage.get("launch")?.status === "failed" ? "failed" : "not tested"}`);
  parts.push(`in-game behavior ${inGameVerified ? "verified" : byStage.get("behavior")?.status === "failed" ? "failed" : "not tested"}`);
  return { status, summary: `${parts.join("; ")}.`, buildVerified, installationVerified, launchVerified, inGameVerified };
}

function installFileCandidates(install: ModInstallRecord, file: ModInstallRecord["files"][number]): string[] {
  const candidates = [
    path.join(install.targetDir, file.target),
    path.join(path.dirname(install.targetDir), file.target),
    path.join(install.targetDir, file.source || file.target),
  ];
  return [...new Set(candidates.map((item) => path.resolve(item)))];
}

async function verifyInstalledFiles(install: ModInstallRecord): Promise<{ verified: number; missing: string[]; mismatched: string[] }> {
  let verified = 0;
  const missing: string[] = [];
  const mismatched: string[] = [];
  for (const file of install.files) {
    const candidates = installFileCandidates(install, file);
    let found = false;
    let matched = false;
    for (const candidate of candidates) {
      if (!(await pathExists(candidate))) continue;
      found = true;
      if (!file.sha256) {
        matched = true;
        break;
      }
      try {
        const hash = sha256(await fsp.readFile(candidate));
        if (hash === file.sha256) {
          matched = true;
          break;
        }
      } catch {
        // try next candidate
      }
    }
    if (matched) verified += 1;
    else if (found) mismatched.push(file.target);
    else missing.push(file.target);
  }
  return { verified, missing, mismatched };
}

export class VerificationManager {
  private readonly store: Store;
  private readonly mods: ModManager;
  private readonly dataDir: string;
  private readonly hub?: WsHub;

  constructor(options: VerificationOptions) {
    this.store = options.store;
    this.mods = options.mods;
    this.dataDir = options.dataDir;
    this.hub = options.hub;
  }

  private emit(report: VerificationReport): void {
    this.store.scheduleSave();
    this.hub?.sendToProfile(report.profileId, { type: "verification:update", report });
  }

  list(profile: Profile, projectId?: string): VerificationReport[] {
    return this.store.getVerificationReports(profile.id, projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(profile: Profile, reportId: string): VerificationReport {
    const report = this.store.findVerificationReport(reportId);
    if (!report || report.profileId !== profile.id) fail(404, "VERIFICATION_NOT_FOUND", "Verification report not found");
    return report;
  }

  latest(profile: Profile, projectId: string): VerificationReport | null {
    return this.list(profile, projectId)[0] ?? null;
  }

  async run(profile: Profile, projectId: string, input: VerificationRunInput = {}): Promise<VerificationReport> {
    const project = await this.mods.getProjectDetail(profile, projectId);
    const adapter = getAdapterForProject(project);
    const stages: VerificationStageResult[] = [];
    const validation = await this.mods.validateProject(profile, projectId);
    const compatibility = validation.compatibility;
    const dependencyErrors = validation.errors.filter((error) => error.startsWith("Missing dependency:"));
    const compatibilityIssues = compatibility.issues;
    const structureErrors = validation.errors.filter((error) => !dependencyErrors.includes(error) && !compatibilityIssues.includes(error));

    const structureDetails = [
      `Manifest: mashforge.mod.json (schemaVersion ${project.manifest.schemaVersion})`,
      `Adapter: ${adapter.name} (${adapter.id})`,
      `Template: ${project.templateId || "(none)"} · mod type: ${project.modType || "(unspecified)"}`,
      `Files: ${project.files.length}`,
      ...structureErrors,
      ...compatibilityIssues.map((issue) => `Compatibility: ${issue}`),
      ...validation.warnings.slice(0, 12),
    ];
    stages.push(
      makeStage(
        "structure",
        structureErrors.length > 0 ? "failed" : compatibilityIssues.length > 0 || validation.warnings.length > 0 ? "warning" : "passed",
        structureErrors.length > 0
          ? `${structureErrors.length} structure error${structureErrors.length === 1 ? "" : "s"}`
          : compatibilityIssues.length > 0
            ? "Project structure is valid, but the adapter reports compatibility issues"
            : validation.warnings.length > 0
              ? "Project structure is valid with warnings"
              : "Project structure and manifest are valid",
        structureDetails,
      ),
    );

    const dependencyDetails: string[] = [];
    let dependencyFailed = false;
    let dependencyWarning = false;
    if (project.manifest.dependencies.length === 0) {
      dependencyDetails.push("No dependencies declared in mashforge.mod.json.");
    }
    for (const dep of project.manifest.dependencies) {
      const match = this.store
        .getModProjects(profile.id)
        .find((candidate) => candidate.id === dep.projectId || candidate.id === dep.id || candidate.slug === dep.id || candidate.name === dep.id);
      if (!match) {
        if (dep.optional) {
          dependencyWarning = true;
          dependencyDetails.push(`Optional dependency not found: ${dep.name || dep.id}`);
        } else {
          dependencyFailed = true;
          dependencyDetails.push(`Missing required dependency: ${dep.name || dep.id}`);
        }
        continue;
      }
      if (dep.version && match.version !== dep.version) {
        dependencyWarning = true;
        dependencyDetails.push(`Dependency ${match.name} is v${match.version}, manifest expects ${dep.version}`);
      } else {
        dependencyDetails.push(`Dependency satisfied: ${match.name} v${match.version}`);
      }
    }
    stages.push(
      makeStage(
        "dependencies",
        dependencyFailed ? "failed" : dependencyWarning ? "warning" : "passed",
        dependencyFailed ? "Required dependencies are missing" : dependencyWarning ? "Dependencies resolved with warnings" : "Dependencies are satisfied",
        dependencyDetails,
      ),
    );

    let buildResult: { ok: boolean; log: string; artifacts: string[] } | null = null;
    if (!adapter.capabilities.build) {
      stages.push(makeStage("build", "skipped", "This adapter does not have a build step", [`Adapter ${adapter.id} does not build artifacts.`]));
    } else {
      buildResult = await this.mods.buildProject(profile, projectId);
      const blockedPattern = /not found|not installed|requires|install .* first|missing|was not found|SDK|SMAPI|BepInEx|dotnet|game folder|no launch target/i;
      const status: VerificationStageStatus = buildResult.ok ? "passed" : blockedPattern.test(buildResult.log) ? "blocked" : "failed";
      stages.push(
        makeStage(
          "build",
          status,
          buildResult.ok ? "Build succeeded" : status === "blocked" ? "Build blocked by a missing tool or game dependency" : "Build failed",
          [buildResult.log.slice(0, 4000), ...(buildResult.artifacts.length > 0 ? [`Artifacts: ${buildResult.artifacts.join(", ")}`] : [])],
          true,
          nowIso(),
          buildResult.log.slice(0, 4000),
        ),
      );
    }

    const projectFiles = await listProjectFiles(project.dir);
    const integrityDetails: string[] = [`Project files hashed: ${projectFiles.length}`];
    let integrityFailed = false;
    let integrityWarning = false;
    for (const rel of projectFiles) {
      try {
        const buffer = await fsp.readFile(path.join(project.dir, rel));
        const reasons = suspiciousReasons(rel, buffer);
        if (reasons.length > 0) {
          integrityWarning = true;
          integrityDetails.push(`Flagged ${rel}: ${reasons.join("; ")} (never executed automatically)`);
        }
        if (isExecutableName(rel)) {
          integrityWarning = true;
          integrityDetails.push(`Executable/script present: ${rel} (never executed automatically)`);
        }
      } catch {
        integrityFailed = true;
        integrityDetails.push(`Could not read project file: ${rel}`);
      }
    }
    if (project.releaseArtifacts && project.releaseArtifacts.length > 0) {
      for (const artifact of project.releaseArtifacts) {
        try {
          const full = safeJoin(project.dir, artifact.path);
          const hash = sha256(await fsp.readFile(full));
          if (hash !== artifact.sha256) {
            integrityFailed = true;
            integrityDetails.push(`Artifact hash mismatch: ${artifact.path}`);
          } else {
            integrityDetails.push(`Artifact verified: ${artifact.path} sha256 ${artifact.sha256.slice(0, 16)}…`);
          }
        } catch {
          integrityFailed = true;
          integrityDetails.push(`Artifact missing: ${artifact.path}`);
        }
      }
    }
    try {
      const manifestText = await fsp.readFile(path.join(project.dir, "mashforge.mod.json"), "utf8");
      JSON.parse(manifestText);
    } catch {
      integrityFailed = true;
      integrityDetails.push("mashforge.mod.json is missing or not valid JSON.");
    }
    stages.push(
      makeStage(
        "integrity",
        integrityFailed ? "failed" : integrityWarning ? "warning" : "passed",
        integrityFailed ? "Integrity checks failed" : integrityWarning ? "Integrity verified with flagged files" : "Project files and artifacts are intact",
        integrityDetails,
      ),
    );

    let installRecord: ModInstallRecord | null = null;
    let installAttempted = false;
    if (input.install === false) {
      stages.push(makeStage("install", "skipped", "Installation verification was not requested", ["Pass install: true to verify installation."]));
    } else if (!adapter.capabilities.install) {
      stages.push(makeStage("install", "skipped", "This adapter does not install files", [`Adapter ${adapter.id} has no install step.`]));
    } else if (!compatibility.canInstall) {
      stages.push(
        makeStage(
          "install",
          "blocked",
          "Installation is blocked because the game folder or adapter requirements are not available",
          [...compatibility.issues, ...compatibility.warnings].slice(0, 12),
        ),
      );
    } else {
      installAttempted = true;
      try {
        const installed = await this.mods.installProject(profile, projectId);
        installRecord = installed.install;
        const check = await verifyInstalledFiles(installRecord);
        const allVerified = installRecord.files.length > 0 && check.verified === installRecord.files.length;
        const details = [
          `Target: ${installRecord.targetDir}`,
          `Backup: ${installRecord.backupDir}`,
          `Installed files: ${installRecord.files.length}`,
          `Verified by SHA-256: ${check.verified}/${installRecord.files.length}`,
          ...(check.missing.length > 0 ? [`Missing after install: ${check.missing.join(", ")}`] : []),
          ...(check.mismatched.length > 0 ? [`Hash mismatch after install: ${check.mismatched.join(", ")}`] : []),
        ];
        stages.push(
          makeStage(
            "install",
            allVerified ? "passed" : "failed",
            allVerified ? `Installed and verified ${check.verified} file${check.verified === 1 ? "" : "s"}` : "Installation did not verify all files",
            details,
          ),
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const blocked = /not found|not installed|requires|Set the game path|no .* folder/i.test(message);
        stages.push(makeStage("install", blocked ? "blocked" : "failed", blocked ? "Installation blocked" : "Installation failed", [message]));
      }
    }

    if (!installRecord) {
      stages.push(makeStage("preserve", "skipped", "No installation was performed, so there was nothing to back up", []));
    } else {
      const existed = installRecord.files.filter((file) => file.existed);
      const missingBackups: string[] = [];
      for (const file of existed) {
        if (!file.backupPath) {
          missingBackups.push(file.target);
          continue;
        }
        const backup = path.join(installRecord.backupDir, file.backupPath);
        if (!(await pathExists(backup))) missingBackups.push(file.target);
      }
      const details = [
        `Pre-existing files: ${existed.length}`,
        `New files: ${installRecord.files.length - existed.length}`,
        `Backup folder: ${installRecord.backupDir}`,
        ...(missingBackups.length > 0 ? [`Missing backups: ${missingBackups.join(", ")}`] : []),
      ];
      stages.push(
        makeStage(
          "preserve",
          missingBackups.length > 0 ? "failed" : existed.length === 0 ? "warning" : "passed",
          missingBackups.length > 0
            ? "Some pre-existing files were not backed up"
            : existed.length === 0
              ? "No pre-existing files were overwritten; nothing needed a backup"
              : `Backed up ${existed.length} pre-existing file${existed.length === 1 ? "" : "s"}`,
          details,
        ),
      );
    }

    if (input.launch !== true) {
      stages.push(makeStage("launch", "not-tested", "Game launch was not requested", ["Use Launch game or record manual launch verification."]));
    } else {
      try {
        const game = await this.mods.getGame(profile, project.gameSlug);
        const launch = await this.mods.launchProject(profile, projectId);
        const observation = input.observeLaunch ? await observeGameLaunch(game, launch) : null;
        const observedOk = !input.observeLaunch || Boolean(observation?.observed);
        const blocked = !launch.ok && /not found|No launch target|Set an executable|not configured/i.test(launch.message);
        const status: VerificationStageStatus = launch.ok && observedOk ? "passed" : launch.ok && input.observeLaunch && !observedOk ? "blocked" : blocked ? "blocked" : "failed";
        const summary =
          status === "passed"
            ? input.observeLaunch
              ? "Game launch observed a running game process"
              : "Game launch requested successfully"
            : status === "blocked"
              ? input.observeLaunch && launch.ok
                ? "Game launch was requested, but no game process was observed"
                : "Game launch blocked"
              : "Game launch failed";
        const details = [
          launch.message,
          launch.command ? `Command: ${launch.command} ${(launch.args || []).join(" ")}` : "",
          launch.pid ? `Process id: ${launch.pid}` : "",
          observation ? `Observation: ${JSON.stringify(observation)}` : "",
        ].filter(Boolean);
        stages.push(
          makeStage(
            "launch",
            status,
            summary,
            details,
            true,
            nowIso(),
            observation ? JSON.stringify(observation) : launch.message,
          ),
        );
      } catch (err) {
        stages.push(makeStage("launch", "failed", "Game launch failed", [err instanceof Error ? err.message : String(err)]));
      }
    }

    stages.push(
      makeStage(
        "behavior",
        "not-tested",
        "In-game behavior requires manual verification in the game",
        ["MashForge never claims in-game behavior without an observed manual test. Record it with the manual verification form after launching the game."],
        false,
      ),
    );

    if (!installRecord) {
      stages.push(makeStage("uninstall", "skipped", "No installation was performed, so there was nothing to uninstall", []));
    } else if (input.uninstall === false) {
      stages.push(makeStage("uninstall", "skipped", "Uninstall verification was not requested", ["Pass uninstall: true to verify uninstall and restore."]));
    } else {
      try {
        await this.mods.uninstallProject(profile, projectId);
        const after = this.store.findModInstallById(installRecord.id);
        const restored = after?.status === "restored";
        const leftover: string[] = [];
        for (const file of installRecord.files) {
          if (file.existed) continue;
          for (const candidate of installFileCandidates(installRecord, file)) {
            if (await pathExists(candidate)) leftover.push(candidate);
          }
        }
        const details = [
          `Install status after uninstall: ${after?.status || "unknown"}`,
          ...(leftover.length > 0 ? [`Files still present after uninstall: ${leftover.join(", ")}`] : ["No newly installed files remain."]),
        ];
        stages.push(
          makeStage(
            "uninstall",
            restored && leftover.length === 0 ? "passed" : "failed",
            restored && leftover.length === 0 ? "Uninstalled and restored backups" : "Uninstall did not fully restore the game folder",
            details,
          ),
        );
      } catch (err) {
        stages.push(makeStage("uninstall", "failed", "Uninstall failed", [err instanceof Error ? err.message : String(err)]));
      }
    }

    const ordered = STAGE_ORDER.map((stage) => stages.find((item) => item.stage === stage)).filter((item): item is VerificationStageResult => Boolean(item));
    const overall = computeOverall(ordered);
    const now = nowIso();
    const report: VerificationReport = {
      id: crypto.randomUUID(),
      projectId: project.id,
      profileId: profile.id,
      createdAt: now,
      updatedAt: now,
      ...overall,
      stages: ordered,
      notes: input.notes ? [input.notes] : [],
      requestedBy: profile.name,
    };
    this.store.addVerificationReport(report);
    project.lastVerification = report;
    project.verificationSummary = report.summary;
    this.mods.recordEvent(project, "verification", `Verification ${report.status}: ${report.summary}`, report.id, profile.name);
    this.emit(report);
    return report;
  }

  async manual(profile: Profile, projectId: string, input: VerificationManualInput): Promise<VerificationReport> {
    if (input.status === "passed" && !input.evidence?.trim()) {
      fail(400, "EVIDENCE_REQUIRED", "Manual passed verification requires evidence (screenshot, log line, or observation record)");
    }
    const project = await this.mods.getProjectDetail(profile, projectId);
    const latest = this.latest(profile, projectId);
    const stages: VerificationStageResult[] = latest
      ? latest.stages.map((stage) => ({ ...stage, details: [...stage.details] }))
      : STAGE_ORDER.map((stage) => makeStage(stage, "not-tested", "Not tested yet", [], false));
    const mappedStage: VerificationStage =
      input.stage === "launch" ? "launch" : input.stage === "install" ? "install" : input.stage === "build" ? "build" : "behavior";
    const existingIndex = stages.findIndex((stage) => stage.stage === mappedStage);
    const now = nowIso();
    const manualStage: VerificationStageResult = {
      id: crypto.randomUUID(),
      stage: mappedStage,
      label: input.stage === "other" ? "Manual verification (other)" : STAGE_LABELS[mappedStage],
      status: input.status,
      summary: input.notes.trim().slice(0, 1000) || `Manual ${mappedStage} verification: ${input.status}`,
      details: [input.notes.trim().slice(0, 4000), input.evidence ? `Evidence: ${input.evidence.trim().slice(0, 2000)}` : ""].filter(Boolean),
      automated: false,
      startedAt: now,
      finishedAt: now,
      evidence: input.evidence?.trim().slice(0, 2000) || null,
    };
    if (existingIndex >= 0) stages[existingIndex] = manualStage;
    else stages.push(manualStage);
    const ordered = STAGE_ORDER.map((stage) => stages.find((item) => item.stage === stage)).filter((item): item is VerificationStageResult => Boolean(item));
    const overall = computeOverall(ordered);
    const report: VerificationReport = {
      id: crypto.randomUUID(),
      projectId: project.id,
      profileId: profile.id,
      createdAt: now,
      updatedAt: now,
      ...overall,
      stages: ordered,
      notes: [...(latest?.notes || []), `Manual ${input.stage} verification: ${input.status} — ${input.notes.trim().slice(0, 500)}`],
      requestedBy: profile.name,
    };
    this.store.addVerificationReport(report);
    project.lastVerification = report;
    project.verificationSummary = report.summary;
    this.mods.recordEvent(project, "verification", `Manual ${input.stage} verification: ${input.status}`, input.notes.slice(0, 2000), profile.name);
    this.emit(report);
    return report;
  }
}
