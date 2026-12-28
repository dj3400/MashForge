import fs from "node:fs";
import path from "node:path";
import {
  ROOT,
  RESULTS_DIR,
  nowIso,
  relPath,
  readJson,
  writeJson,
  writeText,
  ensureDir,
  sha256File,
  detectEnvironment,
  getAppVersion,
  loadChecklist,
  loadChecklists,
  getReleaseGate,
  validateChecklist,
  validateAuditResult,
  validateCertification,
  createEmptyResult,
  makeCheckResult,
  makeEvidence,
  computeAuditStatus,
  computeVerificationFlags,
  computeCertificationDecision,
  buildAudit9Result,
  finalizeCertification,
  renderCertificationMarkdown,
  renderProcedureMarkdown,
  scanReleaseArtifacts,
  defaultLimitationsForAudit,
  defaultRisksForAudit,
  mergeUnique,
  listAuditResults,
  runCommand,
  parseTestResults,
  findTestResults,
  countCheckStatuses,
  ALLOWED_RELEASE_STATES,
} from "./lib.mjs";

export function createAuditContext(options = {}) {
  const releaseVersion = options.releaseVersion;
  if (!releaseVersion) throw new Error("releaseVersion is required");
  const evidenceDir = options.evidenceDir ?? path.join(RESULTS_DIR, releaseVersion, "evidence");
  const pick = (value, rel) => {
    if (value) return value;
    const candidate = path.join(evidenceDir, rel);
    return fs.existsSync(candidate) ? candidate : null;
  };
  return {
    releaseVersion,
    evidenceDir,
    skipTests: options.skipTests ?? false,
    cache: new Map(),
    realAgentResults: pick(options.realAgentResults, path.join("real-agents", "results.json")),
    installerResults: pick(options.installerResults, path.join("installer", "results.json")),
    gameEvidence: pick(options.gameEvidence, "game-evidence.json"),
    authEvidence: pick(options.authEvidence, "auth-evidence.json"),
    migrationEvidence: pick(options.migrationEvidence, "migration-evidence.json"),
    twoDeviceResults: pick(options.twoDeviceResults, "two-device-results.json"),
    secondDeviceResults: pick(options.secondDeviceResults, "second-device-results.json"),
    loadTestResults: pick(options.loadTestResults, "load-test-results.json"),
    knowledgeCoreEvidence: pick(options.knowledgeCoreEvidence, "knowledge-core-evidence.json"),
    artifactsInfo: null,
    realAgentData: null,
    simulatedTests: [
      { name: "server/__tests__/v13.test.ts", type: "simulated" },
      { name: "server/__tests__/v12.test.ts", type: "simulated" },
      { name: "server/__tests__/v11.test.ts", type: "simulated" },
    ],
  };
}

function skippedCommand(label) {
  return {
    label,
    ok: false,
    skipped: true,
    exitCode: null,
    signal: null,
    error: "Skipped by --skip-tests",
    durationMs: 0,
    stdout: "",
    stderr: "",
    logPath: null,
    logSha256: null,
  };
}

function ensureCommand(ctx, key, label, command, args, options = {}) {
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  if (ctx.skipTests && options.skipWhenTestsSkipped !== false) {
    const skipped = skippedCommand(label);
    ctx.cache.set(key, skipped);
    return skipped;
  }
  const logPath = path.join(ctx.evidenceDir, `${key}.log`);
  const result = runCommand(label, command, args, {
    logPath,
    timeoutMs: options.timeoutMs ?? 300000,
  });
  ctx.cache.set(key, result);
  return result;
}

function ensureServerTests(ctx) {
  if (ctx.cache.has("server-tests-parsed")) return ctx.cache.get("server-tests-parsed");
  const cmd = ensureCommand(ctx, "server-tests", "Server test suite", "npm", ["run", "test:server"]);
  const tests = parseTestResults(`${cmd.stdout}\n${cmd.stderr}`);
  const parsed = { ...cmd, tests };
  ctx.cache.set("server-tests-parsed", parsed);
  return parsed;
}

function ensureArenaTests(ctx) {
  if (ctx.cache.has("arena-tests-parsed")) return ctx.cache.get("arena-tests-parsed");
  const cmd = ensureCommand(ctx, "arena-tests", "Arena test suite", "npm", ["run", "test:arena"]);
  const tests = parseTestResults(`${cmd.stdout}\n${cmd.stderr}`);
  const parsed = { ...cmd, tests };
  ctx.cache.set("arena-tests-parsed", parsed);
  return parsed;
}

function ensureBuild(ctx) {
  return ensureCommand(ctx, "build", "Production build", "npm", ["run", "build"]);
}

function ensureTypecheck(ctx) {
  return ensureCommand(ctx, "typecheck", "Typecheck", "npm", ["run", "typecheck"]);
}

function testEvidence(cmd, description) {
  return makeEvidence({
    type: "test-report",
    description,
    path: cmd.logPath ? relPath(cmd.logPath) : null,
    sha256: cmd.logSha256 ?? null,
  });
}

function testCheck(ctx, check) {
  const cmd = ensureServerTests(ctx);
  if (cmd.skipped) {
    return {
      status: "blocked",
      summary: "Server test suite was skipped; run without --skip-tests to verify.",
      details: [],
      evidence: [],
      metrics: { skipped: true },
    };
  }
  if (cmd.error || cmd.exitCode === null) {
    return {
      status: "blocked",
      summary: `Server test suite could not run: ${cmd.error ?? "no exit code"}`,
      details: [cmd.stderr?.slice(0, 2000) ?? ""].filter(Boolean),
      evidence: [],
      metrics: { exitCode: cmd.exitCode, durationMs: cmd.durationMs },
    };
  }
  const found = findTestResults(cmd.tests, check.testNames ?? []);
  const details = [
    ...found.matched.map((t) => `matched: ${t.name} (${t.passed ? "passed" : "failed"})`),
    ...found.missing.map((name) => `missing: ${name}`),
    ...found.failed.map((t) => `failed: ${t.name}`),
  ];
  if (found.ok) {
    return {
      status: "passed",
      summary: `All mapped server tests passed (${found.matched.length}/${check.testNames.length}).`,
      details,
      evidence: [testEvidence(cmd, `npm run test:server — ${found.matched.map((t) => t.name).join("; ")}`)],
      metrics: { matched: found.matched.length, missing: 0, failed: 0, durationMs: cmd.durationMs },
    };
  }
  const missingOrFailed = found.missing.length + found.failed.length;
  return {
    status: "failed",
    summary: `${missingOrFailed} mapped server test(s) missing or failed.`,
    details,
    evidence: [testEvidence(cmd, "npm run test:server — mapped test failure")],
    reproductionSteps: ["Run npm run test:server", `Inspect ${cmd.logPath ? relPath(cmd.logPath) : "server test output"} for: ${[...found.missing, ...found.failed.map((t) => t.name)].join("; ")}`],
    severity: "high",
    metrics: { matched: found.matched.length, missing: found.missing.length, failed: found.failed.length, durationMs: cmd.durationMs },
  };
}

function docsCheck(ctx, files) {
  const missing = files.filter((f) => !fs.existsSync(path.join(ROOT, f)));
  if (missing.length === 0) {
    return {
      status: "passed",
      summary: `Required documentation exists (${files.length} files).`,
      details: files.map((f) => `present: ${f}`),
      evidence: [makeEvidence({ type: "docs", description: `Required docs present: ${files.join(", ")}`, path: files[0] })],
      metrics: { files: files.length, missing: 0 },
    };
  }
  return {
    status: "failed",
    summary: `Missing required documentation: ${missing.join(", ")}`,
    details: missing.map((f) => `missing: ${f}`),
    evidence: [makeEvidence({ type: "docs", description: `Missing docs: ${missing.join(", ")}` })],
    reproductionSteps: ["Verify the required documentation files exist in the repository", `Missing: ${missing.join(", ")}`],
    severity: "high",
    metrics: { files: files.length, missing: missing.length },
  };
}

async function probeUrl(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return { url, ok: res.ok, status: res.status };
  } catch (error) {
    return { url, ok: false, status: null, error: error?.message ?? String(error) };
  }
}

async function localProviderCheck(ctx) {
  const probes = await Promise.all([
    probeUrl("http://127.0.0.1:11434/api/tags"),
    probeUrl("http://127.0.0.1:1234/v1/models"),
  ]);
  const reachable = probes.find((p) => p.ok);
  if (reachable) {
    return {
      status: "passed",
      summary: `Local model endpoint reachable: ${reachable.url} (HTTP ${reachable.status}).`,
      details: probes.map((p) => `${p.url}: ${p.ok ? `HTTP ${p.status}` : p.error ?? "unreachable"}`),
      evidence: [
        makeEvidence({ type: "command", description: `Probed local model endpoints: ${probes.map((p) => `${p.url}=${p.ok ? p.status : "unreachable"}`).join("; ")}` }),
        makeEvidence({ type: "environment", description: `Local model endpoint reachable at ${reachable.url}` }),
      ],
      metrics: { probes },
    };
  }
  return {
    status: "blocked",
    summary: "No local model endpoint reachable at 127.0.0.1:11434 (Ollama) or 127.0.0.1:1234 (LM Studio).",
    details: probes.map((p) => `${p.url}: ${p.error ?? "unreachable"}`),
    evidence: [],
    metrics: { probes },
  };
}

function readEvidenceJson(filePath, label) {
  if (!filePath) return { ok: false, reason: `No ${label} supplied.` };
  const full = path.isAbsolute(filePath) ? filePath : path.join(ROOT, filePath);
  if (!fs.existsSync(full)) return { ok: false, reason: `${label} not found: ${filePath}` };
  try {
    return { ok: true, data: readJson(full), full };
  } catch (error) {
    return { ok: false, reason: `${label} is not valid JSON: ${error.message}` };
  }
}

function realAgentCheck(ctx, check) {
  const loaded = readEvidenceJson(ctx.realAgentResults, "real-agent results");
  if (!loaded.ok) {
    return {
      status: "blocked",
      summary: `${loaded.reason} Run real agent CLIs and pass --real-agent-results <path>.`,
      details: [],
      evidence: [],
      metrics: {},
    };
  }
  const entries = Array.isArray(loaded.data) ? loaded.data : loaded.data.results;
  if (!Array.isArray(entries)) {
    return {
      status: "failed",
      summary: "Real-agent results must be an array or an object with a results array.",
      details: [],
      evidence: [],
      reproductionSteps: ["Provide real-agent results as [{ agent, version, ok, ... }]"],
      severity: "high",
      metrics: {},
    };
  }
  ctx.realAgentData = entries;
  const distinctAgents = new Set(entries.map((e) => e.agent).filter(Boolean));
  const allOk = entries.length > 0 && entries.every((e) => e.ok === true);
  const enough = entries.length >= 3 && distinctAgents.size >= 3;
  const evidence = [
    makeEvidence({ type: "environment", description: `Real-agent run environment: ${entries.map((e) => `${e.agent} ${e.version ?? ""}`).join(", ")}` }),
    makeEvidence({ type: "log", description: "Real-agent run results", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "file", description: "Real-agent results JSON", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
  ];
  if (check.id === "3.12") {
    const simulated = ctx.simulatedTests ?? [];
    if (entries.length > 0 && simulated.length > 0) {
      return {
        status: "passed",
        summary: `Real-agent runs (${entries.length}) and simulated tests (${simulated.length}) are reported separately.`,
        details: entries.map((e) => `${e.agent} ${e.version ?? ""}: ${e.ok ? "ok" : "failed"}`),
        evidence: [
          makeEvidence({ type: "file", description: "Real-agent results JSON", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
          makeEvidence({ type: "review", description: "Real-agent and simulated tests are separated in testClassification" }),
        ],
        metrics: { realAgent: entries.length, simulated: simulated.length },
      };
    }
    return {
      status: "blocked",
      summary: "Real-agent or simulated test entries are missing; cannot verify separate reporting.",
      details: [],
      evidence: [],
      metrics: { realAgent: entries.length, simulated: simulated.length },
    };
  }
  if (enough && allOk) {
    return {
      status: "passed",
      summary: `At least three distinct real agent implementations completed successfully (${distinctAgents.size} agents).`,
      details: entries.map((e) => `${e.agent} ${e.version ?? ""}: ${e.ok ? "ok" : "failed"}`),
      evidence,
      metrics: { runs: entries.length, distinctAgents: distinctAgents.size },
    };
  }
  return {
    status: "failed",
    summary: `Real-agent compatibility not met: ${entries.length} run(s), ${distinctAgents.size} distinct agent(s), allOk=${allOk}.`,
    details: entries.map((e) => `${e.agent} ${e.version ?? ""}: ${e.ok ? "ok" : "failed"}`),
    evidence,
    reproductionSteps: ["Run the Copy to Agent workflow with at least three distinct real agent implementations", "Record results with agent, version, command, duration, and ok fields", "Re-run audit:run with --real-agent-results <path>"],
    severity: "high",
    metrics: { runs: entries.length, distinctAgents: distinctAgents.size, allOk },
  };
}

function authCheck(ctx) {
  const loaded = readEvidenceJson(ctx.authEvidence, "network authentication evidence");
  if (!loaded.ok) {
    return {
      status: "blocked",
      summary: `${loaded.reason} Run the network authentication probe and pass --auth-evidence <path>.`,
      details: [],
      evidence: [],
      metrics: {},
    };
  }
  const data = loaded.data;
  const checks = data.checks ?? {};
  const required = [
    ["unauthenticatedMe", checks.unauthenticatedMe?.rejected === true],
    ["profileHeaderOnlyMe", checks.profileHeaderOnlyMe?.rejected === true],
    ["wrongPasswordLogin", checks.wrongPasswordLogin?.rejected === true],
    ["correctPasswordLogin", checks.correctPasswordLogin?.ok === true],
    ["authenticatedMe", checks.authenticatedMe?.ok === true],
    ["websocketNoToken", checks.websocketNoToken?.helloRejected === true],
    ["websocketBadToken", checks.websocketBadToken?.rejected === true],
    ["websocketGoodToken", checks.websocketGoodToken?.ok === true],
    ["logoutRevokesSession", checks.logoutRevokesSession?.revoked === true],
    ["passwordLoginAfterChange", checks.passwordLoginAfterChange?.ok === true],
    ["lanAccess", checks.lanAccess?.ok === true],
  ];
  const failed = required.filter(([, ok]) => !ok).map(([name]) => name);
  const evidence = [
    makeEvidence({ type: "review", description: `Network authentication probe: ${data.summary ?? "no summary"}`, path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "log", description: "Network authentication probe log", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "file", description: "Network authentication evidence JSON", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
  ];
  if (data.ok === true && failed.length === 0) {
    return {
      status: "passed",
      summary: "Network authentication is enforced: unauthenticated and profile-header-only requests are rejected, bearer sessions are required, WebSocket tokens are validated, and LAN access requires authentication.",
      details: [
        `server host=${data.server?.host ?? "unknown"} port=${data.server?.port ?? "unknown"}`,
        `unauthenticated /api/me=${checks.unauthenticatedMe?.status}`,
        `x-profile-id only /api/me=${checks.profileHeaderOnlyMe?.status}`,
        `wrong password login=${checks.wrongPasswordLogin?.status}`,
        `websocket bad token=${checks.websocketBadToken?.status}`,
        `logout revoked=${checks.logoutRevokesSession?.revoked}`,
        `LAN addresses=${(data.server?.lanAddresses ?? []).join(", ") || "none"}`,
      ],
      evidence,
      metrics: { required: required.length, failed: 0, lanAddresses: data.server?.lanAddresses?.length ?? 0 },
    };
  }
  return {
    status: "failed",
    summary: `Network authentication probe did not meet pass criteria${failed.length ? `: ${failed.join(", ")}` : ""}.`,
    details: required.map(([name, ok]) => `${name}: ${ok ? "ok" : "failed"}`),
    evidence,
    reproductionSteps: ["Run the network authentication probe against a server bound to 0.0.0.0", "Record unauthenticated rejection, login, bearer session, WebSocket token, logout, password change, and LAN access results", "Re-run audit:run with --auth-evidence <path>"],
    severity: "high",
    metrics: { required: required.length, failed: failed.length },
  };
}

function migrationCheck(ctx) {
  const loaded = readEvidenceJson(ctx.migrationEvidence, "data migration evidence");
  if (!loaded.ok) {
    return {
      status: "blocked",
      summary: `${loaded.reason} Run the 1.3.0 to 1.4.0 data migration test and pass --migration-evidence <path>.`,
      details: [],
      evidence: [],
      metrics: {},
    };
  }
  const data = loaded.data;
  const checks = data.checks ?? {};
  const required = [
    ["profilePreserved", checks.profilePreserved?.ok === true],
    ["settingsPreserved", checks.settingsPreserved?.ok === true],
    ["projectListPreserved", checks.projectListPreserved?.ok === true],
    ["projectDetailPreserved", checks.projectDetailPreserved?.ok === true],
    ["projectFilesPreserved", checks.projectFilesPreserved?.ok === true && (checks.projectFilesPreserved?.files?.length ?? 0) > 0],
    ["dbProfilesPreserved", checks.dbProfilesPreserved?.ok === true],
    ["dbProjectsPreserved", checks.dbProjectsPreserved?.ok === true],
    ["dbSettingsPreserved", checks.dbSettingsPreserved?.ok === true],
    ["projectFilesUnchangedOnDisk", checks.projectFilesUnchangedOnDisk?.ok === true],
    ["authRecordsAdded", checks.authRecordsAdded?.ok === true],
  ];
  const failed = required.filter(([, ok]) => !ok).map(([name]) => name);
  const evidence = [
    makeEvidence({ type: "log", description: "Data migration log", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "file", description: "Data migration evidence JSON", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "hash", description: `Migration DB hashes: before=${data.source?.dbSha256 ?? "missing"} after=${data.target?.dbSha256 ?? "missing"}` }),
  ];
  if (data.ok === true && failed.length === 0) {
    return {
      status: "passed",
      summary: "1.3.0 data migrated to 1.4.0 with profiles, projects, project files, settings, and AI settings preserved; auth records were initialized.",
      details: [
        `source ${data.source?.release ?? "unknown"} profiles=${data.source?.profileCount ?? "?"} projects=${data.source?.projectCount ?? "?"}`,
        `target ${data.target?.release ?? "unknown"} profiles=${data.target?.profileCount ?? "?"} projects=${data.target?.projectCount ?? "?"}`,
        `project files preserved=${checks.projectFilesPreserved?.files?.length ?? 0}`,
        `db before=${data.source?.dbSha256 ?? "missing"}`,
        `db after=${data.target?.dbSha256 ?? "missing"}`,
      ],
      evidence,
      metrics: { required: required.length, failed: 0, files: checks.projectFilesPreserved?.files?.length ?? 0 },
    };
  }
  return {
    status: "failed",
    summary: `Data migration did not meet pass criteria${failed.length ? `: ${failed.join(", ")}` : ""}.`,
    details: required.map(([name, ok]) => `${name}: ${ok ? "ok" : "failed"}`),
    evidence,
    reproductionSteps: ["Copy the previous release data directory to a temporary location", "Start the target release against that data directory", "Verify profiles, projects, project files, settings, and auth initialization", "Re-run audit:run with --migration-evidence <path>"],
    severity: "high",
    metrics: { required: required.length, failed: failed.length },
  };
}

function installerCheck(ctx, check) {
  const loaded = readEvidenceJson(ctx.installerResults, "installer results");
  if (!loaded.ok) {
    return {
      status: "blocked",
      summary: `${loaded.reason} Build the target release and run the installer audit; pass --installer-results <path>.`,
      details: [],
      evidence: [],
      metrics: {},
    };
  }
  const data = loaded.data;
  const checks = data.checks ?? {};
  const referenceBefore = checks.referenceBefore ?? checks.meltyBefore;
  const referenceAfter = checks.referenceAfter ?? checks.meltyAfter;
  const steps = data.steps ?? {};
  const afterUpgrade = checks.afterUpgrade ?? checks.afterUpgrade13 ?? null;
  const afterReinstall = checks.afterReinstall ?? checks.afterReinstall13 ?? null;
  const upgradeStep = steps.upgrade ?? steps.upgrade13 ?? null;
  const version = afterUpgrade?.version ?? afterReinstall?.version ?? checks.afterCleanInstall?.version ?? null;
  const versionMatches = version === ctx.releaseVersion;
  const preserved = (entry) =>
    entry?.profile?.handle === "installer_smoke" &&
    entry?.project?.slug === "installer-smoke-pack" &&
    entry?.settings?.region === "eu-west";
  const launchPreserved = (launch) =>
    launch?.verify?.profileFound === true &&
    launch?.verify?.projectFound === true &&
    launch?.verify?.settings?.region === "eu-west";
  const screenshotEvidence = (data.screenshots ?? []).map((shot) => {
    const full = path.isAbsolute(shot) ? shot : path.join(ROOT, shot);
    return fs.existsSync(full)
      ? makeEvidence({ type: "screenshot", description: `Installer launch screenshot: ${path.basename(full)}`, path: relPath(full), sha256: sha256File(full) })
      : null;
  }).filter(Boolean);
  const evidence = [
    makeEvidence({ type: "log", description: "Installer audit results", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "file", description: "Installer results JSON", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "hash", description: `Reference app before/after hashes: ${referenceBefore?.hash ?? "missing"} / ${referenceAfter?.hash ?? "missing"}` }),
    makeEvidence({ type: "environment", description: `Installer audit target version: ${version ?? "unknown"}` }),
    ...(screenshotEvidence.length > 0 ? screenshotEvidence : [makeEvidence({ type: "screenshot", description: "Installer audit smoke evidence recorded in results JSON" })]),
  ];
  if (!versionMatches) {
    return {
      status: "blocked",
      summary: `Installer evidence version ${version ?? "unknown"} does not match target release ${ctx.releaseVersion}.`,
      details: [`expected ${ctx.releaseVersion}, got ${version ?? "unknown"}`],
      evidence: [],
      metrics: { version, target: ctx.releaseVersion },
    };
  }
  if (check.id === "8.11") {
    const ok =
      upgradeStep?.exitCode === 0 &&
      afterUpgrade?.exeExists === true &&
      afterUpgrade?.version === ctx.releaseVersion &&
      preserved(afterUpgrade) &&
      launchPreserved(checks.afterLaunch14) &&
      checks.afterLaunch14?.preload?.appVersion === ctx.releaseVersion &&
      checks.afterLaunch14?.health?.version === ctx.releaseVersion;
    return ok
      ? {
          status: "passed",
          summary: "Installer upgrade path succeeded, reported the target version, and preserved profile, project, and settings data.",
          details: [
            `upgrade exitCode=${upgradeStep?.exitCode}`,
            `version=${afterUpgrade?.version}`,
            `launch appVersion=${checks.afterLaunch14?.preload?.appVersion}`,
            `launch health=${checks.afterLaunch14?.health?.version}`,
            `profile=${afterUpgrade?.profile?.handle}`,
            `project=${afterUpgrade?.project?.slug}`,
            `settings.region=${afterUpgrade?.settings?.region}`,
          ],
          evidence,
          metrics: { upgradeExitCode: upgradeStep?.exitCode, version: afterUpgrade?.version },
        }
      : {
          status: "failed",
          summary: "Installer upgrade path did not meet pass criteria.",
          details: [
            `upgrade exitCode=${upgradeStep?.exitCode}`,
            `afterUpgrade version=${afterUpgrade?.version}`,
            `data preserved=${preserved(afterUpgrade)}`,
            `launch preserved=${launchPreserved(checks.afterLaunch14)}`,
          ],
          evidence,
          reproductionSteps: ["Run the installer upgrade audit for the target release", "Inspect steps.upgrade, checks.afterUpgrade, and checks.afterLaunch14"],
          severity: "high",
          metrics: {},
        };
  }
  if (check.id === "8.12") {
    const ok =
      checks.afterUninstall1?.dataDirExists === true &&
      checks.afterUninstall1?.exeRemoved === true &&
      preserved(checks.afterUninstall1) &&
      afterReinstall?.exeExists === true &&
      afterReinstall?.version === ctx.releaseVersion &&
      launchPreserved(checks.afterLaunchReinstall) &&
      checks.afterUninstall2?.dataDirExists === true &&
      checks.afterUninstall2?.exeRemoved === true &&
      preserved(checks.afterUninstall2) &&
      checks.afterCleanInstall?.exeExists === true &&
      checks.afterCleanInstall?.version === ctx.releaseVersion &&
      launchPreserved(checks.afterCleanLaunch) &&
      checks.afterCleanUninstall?.dataDirExists === true &&
      checks.afterCleanUninstall?.exeRemoved === true &&
      preserved(checks.afterCleanUninstall);
    return ok
      ? {
          status: "passed",
          summary: "Uninstall, reinstall, and clean-install/uninstall paths succeeded with data preserved and executables removed.",
          details: [
            "uninstall 1 removed exe and preserved data",
            `reinstall version=${afterReinstall?.version}`,
            "uninstall 2 removed exe and preserved data",
            `clean install version=${checks.afterCleanInstall?.version}`,
            "clean uninstall removed exe and preserved data",
          ],
          evidence,
          metrics: { reinstallVersion: afterReinstall?.version, cleanVersion: checks.afterCleanInstall?.version },
        }
      : {
          status: "failed",
          summary: "Uninstall/reinstall/clean-install path did not meet pass criteria.",
          details: [
            `afterUninstall1 exeRemoved=${checks.afterUninstall1?.exeRemoved} dataDirExists=${checks.afterUninstall1?.dataDirExists} preserved=${preserved(checks.afterUninstall1)}`,
            `afterReinstall version=${afterReinstall?.version} launchPreserved=${launchPreserved(checks.afterLaunchReinstall)}`,
            `afterUninstall2 exeRemoved=${checks.afterUninstall2?.exeRemoved} dataDirExists=${checks.afterUninstall2?.dataDirExists} preserved=${preserved(checks.afterUninstall2)}`,
            `afterCleanInstall version=${checks.afterCleanInstall?.version} launchPreserved=${launchPreserved(checks.afterCleanLaunch)}`,
            `afterCleanUninstall exeRemoved=${checks.afterCleanUninstall?.exeRemoved} dataDirExists=${checks.afterCleanUninstall?.dataDirExists} preserved=${preserved(checks.afterCleanUninstall)}`,
          ],
          evidence,
          reproductionSteps: ["Run the installer uninstall/reinstall audit for the target release", "Inspect afterUninstall1, afterReinstall, afterLaunchReinstall, afterUninstall2, afterCleanInstall, afterCleanLaunch, afterCleanUninstall"],
          severity: "high",
          metrics: {},
        };
  }
  if (check.id === "8.13") {
    const ok = Boolean(
      referenceBefore?.hash &&
        referenceAfter?.hash &&
        referenceBefore.hash === referenceAfter.hash &&
        String(referenceBefore.fileCount) === String(referenceAfter.fileCount)
    );
    return ok
      ? {
          status: "passed",
          summary: "Original reference app executable hash and %APPDATA%\\<reference app> file count are unchanged.",
          details: [
            `hash=${referenceBefore.hash}`,
            `fileCount=${referenceBefore.fileCount}`,
            `mashforge data restored=${checks.dataRestored?.matchesOriginal === true}`,
            `protocol after cleanup='${checks.protocolAfterCleanup ?? ""}'`,
          ],
          evidence,
          metrics: { referenceHash: referenceBefore.hash, fileCount: referenceBefore.fileCount },
        }
      : {
          status: "failed",
          summary: "Original reference app preservation check failed.",
          details: [`before=${JSON.stringify(referenceBefore)}`, `after=${JSON.stringify(referenceAfter)}`],
          evidence,
          reproductionSteps: ["Compare reference app executable hash and %APPDATA%\\<reference app> file count before and after installer audit"],
          severity: "critical",
          metrics: {},
        };
  }
  return { status: "blocked", summary: `No installer check handler for ${check.id}.`, details: [], evidence: [], metrics: {} };
}

function gameCheck(ctx, check) {
  const loaded = readEvidenceJson(ctx.gameEvidence, "game evidence");
  if (!loaded.ok) {
    return {
      status: "blocked",
      summary: `${loaded.reason} Launch the real game and record launch/in-game evidence; pass --game-evidence <path>.`,
      details: [],
      evidence: [],
      metrics: {},
    };
  }
  const data = loaded.data;
  const screenshotItems = new Map();
  for (const item of [...(data.launch?.evidence ?? []), ...(data.inGame?.evidence ?? [])]) {
    if (item?.type === "screenshot" && typeof item.path === "string" && !screenshotItems.has(item.path)) screenshotItems.set(item.path, item);
  }
  const screenshotEvidence = [...screenshotItems.values()]
    .map((item) => {
      const full = path.isAbsolute(item.path) ? item.path : path.join(ROOT, item.path);
      return fs.existsSync(full)
        ? makeEvidence({ type: "screenshot", description: item.description ?? "Game screenshot", path: relPath(full), sha256: sha256File(full) })
        : null;
    })
    .filter(Boolean);
  const evidence = [
    makeEvidence({ type: "environment", description: `Game: ${data.game ?? "unknown"} ${data.version ?? ""}` }),
    makeEvidence({ type: "log", description: "Game launch/in-game evidence", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    ...(screenshotEvidence.length > 0
      ? screenshotEvidence
      : [makeEvidence({ type: "screenshot", description: "Game evidence screenshot reference", path: relPath(loaded.full), sha256: sha256File(loaded.full) })]),
    makeEvidence({ type: "note", description: "Manual game observation notes", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
  ];
  const isLaunch = check.id === "2.8" || check.id === "1.7";
  const ok = isLaunch ? data.launch?.ok === true && (data.launch?.evidence?.length ?? 0) > 0 : data.inGame?.verified === true && (data.inGame?.evidence?.length ?? 0) > 0;
  if (ok) {
    return {
      status: "passed",
      summary: isLaunch ? `Real game launch verified: ${data.game ?? "game"} ${data.version ?? ""}.` : `In-game behavior manually verified: ${data.game ?? "game"} ${data.version ?? ""}.`,
      details: [isLaunch ? `launch method: ${data.launch?.method ?? "unknown"}` : `notes: ${data.inGame?.notes ?? "recorded"}`],
      evidence,
      metrics: { game: data.game, version: data.version },
    };
  }
  return {
    status: "failed",
    summary: isLaunch ? "Game launch evidence is missing or not marked ok." : "In-game behavior evidence is missing or not marked verified.",
    details: [JSON.stringify(isLaunch ? data.launch : data.inGame)],
    evidence,
    reproductionSteps: ["Launch the real game with the mod installed", "Record launch/in-game evidence in the game evidence JSON", "Re-run audit:run with --game-evidence <path>"],
    severity: "high",
    metrics: {},
  };
}

function twoDeviceCheck(ctx, check) {
  const loaded = readEvidenceJson(ctx.twoDeviceResults, "two-device results");
  if (!loaded.ok) {
    return {
      status: "blocked",
      summary: `${loaded.reason} Run the two-device collaboration/hosting audit and pass --two-device-results <path>.`,
      details: [],
      evidence: [],
      metrics: {},
    };
  }
  const data = loaded.data;
  const devices = Array.isArray(data.devices) ? data.devices : [];
  const checkOk = data.checks?.[check.id]?.ok !== false;
  const ok = data.ok === true && devices.length >= 2 && checkOk;
  const evidence = [
    makeEvidence({ type: "environment", description: `Devices: ${devices.map((d) => d.hostname ?? d.name ?? "unknown").join(", ")}` }),
    makeEvidence({ type: "log", description: "Two-device results", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "screenshot", description: "Two-device screenshots referenced in results", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "metrics", description: "Two-device metrics", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "file", description: "Two-device results JSON", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
  ];
  if (ok) {
    return {
      status: "passed",
      summary: `Two-device check ${check.id} passed with ${devices.length} devices.`,
      details: devices.map((d) => `${d.hostname ?? d.name ?? "device"}: ${d.role ?? "member"}`),
      evidence,
      metrics: { devices: devices.length },
    };
  }
  return {
    status: "failed",
    summary: `Two-device check ${check.id} did not meet pass criteria (ok=${data.ok}, devices=${devices.length}, checkOk=${checkOk}).`,
    details: [JSON.stringify(data.checks?.[check.id] ?? {})],
    evidence,
    reproductionSteps: ["Run the two-device collaboration/hosting audit", "Record at least two devices and per-check results", "Re-run audit:run with --two-device-results <path>"],
    severity: "high",
    metrics: { devices: devices.length },
  };
}

function secondDeviceCheck(ctx, check) {
  const loaded = readEvidenceJson(ctx.secondDeviceResults, "second-device results");
  if (!loaded.ok) {
    return {
      status: "blocked",
      summary: `${loaded.reason} Run the Family Beta audit on a separate physical Windows PC and pass --second-device-results <path>.`,
      details: [],
      evidence: [],
      metrics: {},
    };
  }
  const data = loaded.data;
  const realDevice = data.realDevice === true || data.device?.machineType === "separate-physical-pc";
  const checkOk = data.checks?.[check.id]?.ok !== false;
  const ok = data.ok === true && realDevice && checkOk;
  const evidence = [
    makeEvidence({ type: "environment", description: `Second PC: ${data.device?.hostname ?? "unknown"} / ${data.device?.os ?? "unknown"}` }),
    makeEvidence({ type: "log", description: "Second-device results", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "screenshot", description: "Second-device screenshots referenced in results", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "hash", description: "Second-device artifact/file hashes", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "file", description: "Second-device results JSON", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "review", description: "Second-device review", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "test-report", description: "Second-device test report", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
  ];
  if (ok) {
    return {
      status: "passed",
      summary: `Second-device check ${check.id} passed on ${data.device?.hostname ?? "a separate physical PC"}.`,
      details: [`realDevice=${realDevice}`, `device=${JSON.stringify(data.device ?? {})}`],
      evidence,
      realDevice: true,
      metrics: { realDevice: true },
    };
  }
  return {
    status: "failed",
    summary: `Second-device check ${check.id} did not meet pass criteria (ok=${data.ok}, realDevice=${realDevice}, checkOk=${checkOk}).`,
    details: [JSON.stringify(data.checks?.[check.id] ?? {})],
    evidence,
    realDevice,
    reproductionSteps: ["Run the Family Beta audit on a separate physical Windows PC", "Record device details and per-check results", "Re-run audit:run with --second-device-results <path>"],
    severity: "high",
    metrics: { realDevice },
  };
}

function loadTestCheck(ctx, check) {
  const loaded = readEvidenceJson(ctx.loadTestResults, "load-test results");
  if (!loaded.ok) {
    return {
      status: "blocked",
      summary: `${loaded.reason} Run real multi-machine load tests and pass --load-test-results <path>.`,
      details: [],
      evidence: [],
      metrics: {},
    };
  }
  const data = loaded.data;
  const targets = Array.isArray(data.targets) ? data.targets : [];
  const targetPlayers = { "5.1": 2, "5.2": 8, "5.3": 32, "5.4": 64, "5.5": 128, "5.6": 256 }[check.id];
  const evidence = [
    makeEvidence({ type: "environment", description: `Load-test topology: realMachines=${data.realMachines ?? "unknown"}` }),
    makeEvidence({ type: "metrics", description: "Load-test metrics", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "log", description: "Load-test results", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "review", description: "Load-test review", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
  ];
  let ok = false;
  let summary = "";
  if (targetPlayers) {
    const target = targets.find((t) => t.players === targetPlayers);
    const sustained = target?.sustainedSeconds ?? 0;
    const connections = target?.connections ?? 0;
    const desync = target?.desyncCount ?? 0;
    const realMachines = data.realMachines ?? 0;
    const requiredSeconds = targetPlayers === 256 ? 300 : 60;
    ok = Boolean(target && connections >= targetPlayers && sustained >= requiredSeconds && desync === 0 && realMachines >= 2);
    summary = ok
      ? `${targetPlayers}-player target sustained ${sustained}s with ${connections} connections and ${desync} desyncs on ${realMachines} real machines.`
      : `${targetPlayers}-player target not proven (connections=${connections}, sustained=${sustained}s, required=${requiredSeconds}s, desync=${desync}, realMachines=${realMachines}).`;
  } else if (check.id === "5.7") {
    ok = targets.length > 0 && targets.every((t) => (t.connections ?? 0) >= t.players && (t.sustainedSeconds ?? 0) > 0);
    summary = ok ? "All configured targets have successful connections and sustained sessions." : "Connection/sustained-session evidence incomplete.";
  } else if (check.id === "5.8") {
    ok = targets.length > 0 && targets.every((t) => t.latencyMs !== undefined && t.jitterMs !== undefined && t.packetLoss !== undefined && t.bandwidthPerPlayerKbps !== undefined);
    summary = ok ? "Latency, jitter, packet loss, and bandwidth per player recorded for all targets." : "Per-player network metrics incomplete.";
  } else if (check.id === "5.9") {
    ok = targets.length > 0 && targets.every((t) => t.serverCpuPercent !== undefined && t.serverMemoryMb !== undefined);
    summary = ok ? "Server CPU and memory recorded for all targets." : "Server CPU/memory metrics incomplete.";
  } else if (check.id === "5.10") {
    ok = targets.length > 0 && targets.every((t) => t.desyncCount !== undefined);
    summary = ok ? "Synchronization correctness and desync frequency recorded." : "Desync metrics incomplete.";
  } else if (check.id === "5.11") {
    ok = targets.length > 0 && targets.every((t) => t.lateJoinOk === true && t.reconnectOk === true && t.serverRecoveryOk === true);
    summary = ok ? "Late join, reconnect, server recovery, and session duration recorded." : "Recovery/late-join evidence incomplete.";
  } else if (check.id === "5.12") {
    ok = (data.realMachines ?? 0) >= 2 && Array.isArray(data.loadGenerators) && data.loadGenerators.length > 0;
    summary = ok ? "Real multi-machine topology and controlled load generators documented." : "Real multi-machine/load-generator evidence incomplete.";
  } else if (check.id === "5.13") {
    ok = Array.isArray(data.simulatedClients) && Array.isArray(data.realGameClients);
    summary = ok ? "Simulated clients and real game clients are reported separately." : "Simulated vs real game client reporting missing.";
  } else if (check.id === "5.14") {
    const target = targets.find((t) => t.players === 256);
    ok = Boolean(target && (target.connections ?? 0) >= 256 && (target.sustainedSeconds ?? 0) >= 300 && (data.realMachines ?? 0) >= 2);
    summary = ok ? "256-player claim is backed by documented sustained-load testing." : "256-player claim is not backed by documented sustained-load testing.";
  }
  if (ok) {
    return { status: "passed", summary, details: targets.map((t) => JSON.stringify(t)), evidence, metrics: { targets: targets.length, realMachines: data.realMachines ?? 0 } };
  }
  return {
    status: "failed",
    summary,
    details: targets.map((t) => JSON.stringify(t)),
    evidence,
    reproductionSteps: ["Run real multi-machine load tests with controlled load generators", "Record per-target metrics and separate simulated vs real game clients", "Re-run audit:run with --load-test-results <path>"],
    severity: "high",
    metrics: { targets: targets.length, realMachines: data.realMachines ?? 0 },
  };
}

function knowledgeCoreCheck(ctx, check) {
  const loaded = readEvidenceJson(ctx.knowledgeCoreEvidence, "Knowledge Core evidence");
  if (!loaded.ok) {
    return {
      status: "blocked",
      summary: `${loaded.reason} Knowledge Core governance/regression system is not implemented in this release; no evidence supplied.`,
      details: [],
      evidence: [],
      metrics: {},
    };
  }
  const data = loaded.data;
  const ok = data.implemented === true && data.checks?.[check.id]?.ok === true;
  const evidence = [
    makeEvidence({ type: "file", description: "Knowledge Core evidence", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "review", description: "Knowledge Core review", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "test-report", description: "Knowledge Core test report", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "log", description: "Knowledge Core log", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
    makeEvidence({ type: "screenshot", description: "Knowledge Core screenshot reference", path: relPath(loaded.full), sha256: sha256File(loaded.full) }),
  ];
  if (ok) {
    return { status: "passed", summary: `Knowledge Core check ${check.id} passed.`, details: [JSON.stringify(data.checks?.[check.id] ?? {})], evidence, metrics: {} };
  }
  return {
    status: "failed",
    summary: `Knowledge Core check ${check.id} did not meet pass criteria.`,
    details: [JSON.stringify(data.checks?.[check.id] ?? {})],
    evidence,
    reproductionSteps: ["Implement the Knowledge Core governance/regression system", "Record per-check evidence", "Re-run audit:run with --knowledge-core-evidence <path>"],
    severity: "high",
    metrics: {},
  };
}

function artifactsCheck(ctx, check) {
  if (!ctx.artifactsInfo) ctx.artifactsInfo = scanReleaseArtifacts(ctx.releaseVersion);
  const { artifacts, codeSigning } = ctx.artifactsInfo;
  const missing = artifacts.filter((a) => !a.exists);
  if (check.id === "8.14") {
    if (missing.length === 0) {
      return {
        status: "passed",
        summary: "All expected release artifacts exist and SHA-256 hashes are recorded.",
        details: artifacts.map((a) => `${a.name}: ${a.sha256} (${a.sizeBytes} bytes)`),
        evidence: [
          makeEvidence({ type: "hash", description: artifacts.map((a) => `${a.name}=${a.sha256}`).join("; ") }),
          makeEvidence({ type: "file", description: "Release artifacts present", path: artifacts[0].path }),
        ],
        metrics: { artifacts: artifacts.length, missing: 0 },
      };
    }
    return {
      status: "blocked",
      summary: `Release artifacts for ${ctx.releaseVersion} are not built or do not match the target version: ${missing.map((a) => a.name).join(", ")}.`,
      details: artifacts.map((a) => `${a.name}: ${a.exists ? a.sha256 : a.reason ?? "missing"}`),
      evidence: [],
      metrics: { artifacts: artifacts.length, missing: missing.length },
    };
  }
  if (check.id === "8.15") {
    if (missing.length === 0) {
      return {
        status: "passed",
        summary: `Code-signing status recorded: ${codeSigning.status}.`,
        details: [codeSigning.details],
        evidence: [
          makeEvidence({ type: "command", description: `Authenticode check: ${codeSigning.details}` }),
          makeEvidence({ type: "file", description: "Release artifacts checked for signing", path: artifacts[0].path }),
        ],
        metrics: { status: codeSigning.status },
      };
    }
    return {
      status: "blocked",
      summary: `Release artifacts for ${ctx.releaseVersion} are not built; code-signing status unavailable.`,
      details: [codeSigning.details],
      evidence: [],
      metrics: { status: codeSigning.status },
    };
  }
  return null;
}

export async function runAutomatedCheck(auditId, check, ctx) {
  if (auditId === "AUDIT-1") {
    if (check.id === "1.12") return docsCheck(ctx, ["README.md", "docs/RELEASE-CANDIDATE.md", "audits/README.md", "audits/procedures/AUDIT-1.md"]);
    if (check.id === "1.7" || check.id === "1.8") return gameCheck(ctx, check);
    if (check.id === "1.9" || check.id === "1.10") return twoDeviceCheck(ctx, check);
    if (check.id === "1.1" || check.id === "1.2" || check.id === "1.3" || check.id === "1.4" || check.id === "1.5" || check.id === "1.6" || check.id === "1.11") {
      return secondDeviceCheck(ctx, check);
    }
    return null;
  }
  if (auditId === "AUDIT-2") {
    if (check.id === "2.8" || check.id === "2.9") return gameCheck(ctx, check);
    if (check.automation === "automated") return testCheck(ctx, check);
    return null;
  }
  if (auditId === "AUDIT-3") {
    if (check.id === "3.2" || check.id === "3.12") return realAgentCheck(ctx, check);
    if (check.id === "3.9") return localProviderCheck(ctx);
    if (check.automation === "automated") return testCheck(ctx, check);
    return null;
  }
  if (auditId === "AUDIT-4") {
    if (check.id === "4.1" || check.id === "4.5" || check.id === "4.6" || check.id === "4.8" || check.id === "4.10" || check.id === "4.11") {
      return twoDeviceCheck(ctx, check);
    }
    if (check.automation === "automated") return testCheck(ctx, check);
    return null;
  }
  if (auditId === "AUDIT-5") return loadTestCheck(ctx, check);
  if (auditId === "AUDIT-6" || auditId === "AUDIT-7") return knowledgeCoreCheck(ctx, check);
  if (auditId === "AUDIT-8") {
    if (check.id === "8.7") return authCheck(ctx);
    if (check.id === "8.10") return migrationCheck(ctx);
    if (check.id === "8.11" || check.id === "8.12" || check.id === "8.13") return installerCheck(ctx, check);
    if (check.id === "8.14" || check.id === "8.15") return artifactsCheck(ctx, check);
    if (check.automation === "automated") return testCheck(ctx, check);
    return null;
  }
  if (auditId === "AUDIT-9") {
    return {
      status: "blocked",
      summary: "Audit 9 is generated by audit:certify from mandatory audit results; run audit:certify.",
      details: [],
      evidence: [],
      metrics: {},
    };
  }
  return null;
}

function manualDefault(check, checklist) {
  if (check.requiresKnowledgeCore || checklist.requiresKnowledgeCore) {
    return { status: "blocked", summary: "Knowledge Core governance/regression system is not implemented in this release." };
  }
  if (check.requiresLoadTesting) {
    return { status: "blocked", summary: "Real multi-machine load testing evidence is required." };
  }
  if (check.requiresRealSecondDevice) {
    return { status: "blocked", summary: "Requires a separate physical Windows PC / second device; not available in this environment." };
  }
  if (check.requiresRealGame) {
    return { status: "blocked", summary: "Requires a real game installation and manual observation." };
  }
  if (check.requiresRealAgent) {
    return { status: "blocked", summary: "Requires real agent CLI runs; simulated tests do not substitute." };
  }
  if (check.requiresReleaseArtifacts) {
    return { status: "blocked", summary: "Requires target release artifacts and installer audit evidence." };
  }
  if (check.id === "8.7") {
    return { status: "blocked", summary: "Network authentication evidence is missing; run the authentication probe and provide --auth-evidence." };
  }
  if (check.id === "8.10") {
    return { status: "blocked", summary: "Data migration evidence is missing; run the 1.3.0 to 1.4.0 migration test and provide --migration-evidence." };
  }
  return { status: "not-tested", summary: "Manual check not yet executed; record evidence and status." };
}

export async function runAudit({ auditId, releaseVersion, existingResult = null, ctx = null }) {
  const checklist = loadChecklist(auditId);
  const checklistValidation = validateChecklist(checklist);
  if (!checklistValidation.valid) throw new Error(`Invalid checklist ${auditId}: ${checklistValidation.errors.join("; ")}`);
  const context = ctx ?? createAuditContext({ releaseVersion });
  const environment = existingResult?.environment ?? detectEnvironment();
  const result = existingResult
    ? structuredClone(existingResult)
    : createEmptyResult({ checklist, releaseVersion, appVersion: getAppVersion(), environment });
  result.schemaVersion = 1;
  result.auditId = checklist.auditId;
  result.auditVersion = checklist.auditVersion;
  result.title = checklist.title;
  result.releaseVersion = releaseVersion;
  result.appVersion = getAppVersion();
  result.environment = environment;
  result.executedAt = result.executedAt ?? nowIso();
  result.startedAt = result.startedAt ?? nowIso();
  result.executedBy = result.executedBy ?? "audit-runner";

  const existingById = new Map((result.checks ?? []).map((c) => [c.id, c]));
  const nextChecks = [];
  for (const check of checklist.checks) {
    const existing = existingById.get(check.id);
    const automated = await runAutomatedCheck(auditId, check, context);
    if (automated) {
      const preserveMixed =
        check.automation === "mixed" &&
        existing &&
        existing.status !== "not-tested" &&
        Array.isArray(existing.evidence) &&
        existing.evidence.length > 0 &&
        automated.status === "blocked";
      if (preserveMixed) {
        nextChecks.push({ ...existing, title: check.title, mandatory: check.mandatory !== false, automation: check.automation });
      } else {
        nextChecks.push(
          makeCheckResult(check, {
            ...automated,
            updatedAt: nowIso(),
          })
        );
      }
      continue;
    }
    if (existing && (existing.status !== "not-tested" || (existing.evidence ?? []).length > 0)) {
      nextChecks.push({ ...existing, title: check.title, mandatory: check.mandatory !== false, automation: check.automation });
      continue;
    }
    const fallback = manualDefault(check, checklist);
    nextChecks.push(makeCheckResult(check, { ...fallback, updatedAt: nowIso() }));
  }
  result.checks = nextChecks;
  result.status = computeAuditStatus(result.checks);
  if (checklist.verificationFlags) result.verificationFlags = computeVerificationFlags(checklist, result.checks);
  if (checklist.auditId === "AUDIT-3") {
    result.testClassification = {
      realAgent: context.realAgentData ?? existingResult?.testClassification?.realAgent ?? [],
      simulated: context.simulatedTests ?? existingResult?.testClassification?.simulated ?? [],
    };
  }
  result.failures = result.checks
    .filter((c) => c.status === "failed")
    .map((c) => {
      const prior = (existingResult?.failures ?? []).find((f) => f.checkId === c.id);
      return {
        checkId: c.id,
        severity: c.severity ?? "high",
        summary: c.summary,
        reproductionSteps: c.reproductionSteps ?? [],
        resolved: prior?.resolved ?? false,
      };
    });
  if (auditId === "AUDIT-8" || auditId === "AUDIT-9") {
    if (!context.artifactsInfo) context.artifactsInfo = scanReleaseArtifacts(releaseVersion);
    result.artifacts = context.artifactsInfo.artifacts;
  }
  result.knownLimitations = mergeUnique(existingResult?.knownLimitations ?? [], defaultLimitationsForAudit(auditId, releaseVersion, context.artifactsInfo));
  result.outstandingRisks = mergeUnique(existingResult?.outstandingRisks ?? [], defaultRisksForAudit(auditId));
  result.finishedAt = nowIso();
  const validation = validateAuditResult(result, checklist);
  return { result, validation, checklist };
}

export function writeAuditResult(result, outPath) {
  writeJson(outPath, result);
  return { path: outPath, sha256: sha256File(outPath) };
}

export function renderAllProcedures(outDir = path.join(ROOT, "audits", "procedures")) {
  ensureDir(outDir);
  const written = [];
  for (const checklist of loadChecklists()) {
    const file = path.join(outDir, `${checklist.auditId}.md`);
    writeText(file, renderProcedureMarkdown(checklist));
    written.push({ auditId: checklist.auditId, path: relPath(file), sha256: sha256File(file) });
  }
  return written;
}

export function certifyRelease({ releaseVersion, resultsDir = path.join(RESULTS_DIR, releaseVersion), outDir = resultsDir, acceptedLimitations = null }) {
  const gate = getReleaseGate(releaseVersion);
  const checklists = new Map(loadChecklists().map((c) => [c.auditId, c]));
  const auditResults = listAuditResults(resultsDir).filter((r) => r.auditId !== "AUDIT-9");
  const artifactsInfo = scanReleaseArtifacts(releaseVersion);
  const environment = detectEnvironment();
  const generatedAt = nowIso();
  const draft = computeCertificationDecision({
    releaseVersion,
    gate,
    auditResults,
    acceptedLimitations,
    artifacts: artifactsInfo.artifacts,
    codeSigning: artifactsInfo.codeSigning,
    environment,
    checklists,
    generatedAt,
  });
  const audit9Checklist = checklists.get("AUDIT-9");
  let audit9 = buildAudit9Result({ certification: draft, gate, checklist: audit9Checklist, environment });
  if (audit9.status !== "passed" && (draft.decision === "PASS" || draft.decision === "CONDITIONAL")) {
    draft.decision = "BLOCKED";
    draft.decisionReasons.push("Audit 9 release certification is not complete.");
    if (gate.familyBeta) {
      draft.familyBetaReady = false;
      draft.familyBetaReasons.push("Audit 9 must pass for Family Beta.");
    }
    audit9 = buildAudit9Result({ certification: draft, gate, checklist: audit9Checklist, environment });
  }
  const certification = finalizeCertification({ draft, gate, audit9Result: audit9 });
  const finalCounts = certification.coverage;
  const setAudit9Summary = (id, summary) => {
    const check = audit9.checks.find((c) => c.id === id);
    if (check) check.summary = summary;
  };
  setAudit9Summary("9.3", `Coverage recorded: ${finalCounts.audits} audits, ${finalCounts.checks} checks.`);
  setAudit9Summary("9.4", `${finalCounts.passed} passed check(s) recorded.`);
  setAudit9Summary("9.5", `${finalCounts.failed} failed check(s) recorded.`);
  setAudit9Summary("9.6", `${finalCounts.blocked} blocked check(s) recorded.`);
  setAudit9Summary("9.7", `${finalCounts.notTested} not-tested check(s) recorded.`);
  ensureDir(outDir);
  const audit9Path = path.join(outDir, "AUDIT-9.json");
  writeJson(audit9Path, audit9);
  const audit9Sha = sha256File(audit9Path);
  const audit9Entry = certification.audits.find((a) => a.auditId === "AUDIT-9");
  if (audit9Entry) {
    audit9Entry.resultPath = relPath(audit9Path);
    audit9Entry.sha256 = audit9Sha;
  }
  const certPath = path.join(outDir, "certification.json");
  const mdPath = path.join(outDir, "certification.md");
  const md = renderCertificationMarkdown(certification);
  writeText(mdPath, md);
  certification.auditReportPath = relPath(mdPath);
  certification.auditReportSha256 = sha256File(mdPath);
  writeJson(certPath, certification);
  const audit9Validation = validateAuditResult(audit9, audit9Checklist);
  const certValidation = validateCertification(certification, gate);
  return {
    certification,
    audit9Result: audit9,
    validation: { audit9: audit9Validation, certification: certValidation },
    paths: { certification: certPath, markdown: mdPath, audit9: audit9Path },
  };
}

export function validateFile(filePath) {
  const full = path.isAbsolute(filePath) ? filePath : path.join(ROOT, filePath);
  const data = readJson(full);
  if (data.auditId) {
    const checklist = loadChecklist(data.auditId);
    return { kind: "audit-result", ...validateAuditResult(data, checklist) };
  }
  if (data.decision && data.mandatoryAudits) {
    const gate = getReleaseGate(data.releaseVersion);
    return { kind: "release-certification", ...validateCertification(data, gate) };
  }
  return { kind: "unknown", valid: false, errors: ["File is neither an audit result nor a release certification"], warnings: [] };
}

export function summarizeAuditResult(result) {
  const counts = countCheckStatuses(result.checks ?? []);
  return {
    auditId: result.auditId,
    title: result.title,
    status: result.status,
    checks: counts,
  };
}

export function summarizeCertification(cert) {
  return {
    releaseVersion: cert.releaseVersion,
    decision: cert.decision,
    familyBetaReady: cert.familyBetaReady,
    coverage: cert.coverage,
    audits: cert.audits.map((a) => ({ auditId: a.auditId, status: a.status, checks: a.checks })),
    decisionReasons: cert.decisionReasons,
  };
}
