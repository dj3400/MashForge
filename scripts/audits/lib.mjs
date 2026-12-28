import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const AUDITS_DIR = path.join(ROOT, "audits");
export const CHECKLISTS_DIR = path.join(AUDITS_DIR, "checklists");
export const RESULTS_DIR = path.join(AUDITS_DIR, "results");
export const EVIDENCE_DIR = path.join(AUDITS_DIR, "evidence");
export const PROCEDURES_DIR = path.join(AUDITS_DIR, "procedures");
export const SCHEMAS_DIR = path.join(AUDITS_DIR, "schemas");
export const RELEASE_GATES_PATH = path.join(AUDITS_DIR, "release-gates.json");
export const ALLOWED_AUDIT_STATUSES = ["passed", "failed", "blocked", "not-tested"];
export const ALLOWED_RELEASE_STATES = ["PASS", "CONDITIONAL", "BLOCKED", "FAILED"];
export const ALLOWED_SEVERITIES = ["critical", "high", "medium", "low"];

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function writeJson(file, data) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

export function writeText(file, text) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, text, "utf8");
}

export function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").toUpperCase();
}

export function sha256Text(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex").toUpperCase();
}

export function nowIso() {
  return new Date().toISOString();
}

export function relPath(file) {
  return path.relative(ROOT, file).replace(/\\/g, "/");
}

export function getAppVersion() {
  return readJson(path.join(ROOT, "package.json")).version;
}

export function getElectronVersion() {
  const pkg = readJson(path.join(ROOT, "package.json"));
  return pkg.devDependencies?.electron ?? "unknown";
}

export function detectEnvironment() {
  return {
    hostname: os.hostname(),
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    nodeVersion: process.version,
    appVersion: getAppVersion(),
    electronVersion: getElectronVersion(),
    timestamp: nowIso(),
    cwd: ROOT,
    machineType: "local",
  };
}

export function loadChecklists() {
  const files = fs
    .readdirSync(CHECKLISTS_DIR)
    .filter((f) => /^AUDIT-[1-9]\.json$/.test(f))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  return files.map((f) => readJson(path.join(CHECKLISTS_DIR, f)));
}

export function loadChecklist(auditId) {
  const file = path.join(CHECKLISTS_DIR, `${auditId}.json`);
  if (!fs.existsSync(file)) throw new Error(`Checklist not found: ${auditId}`);
  return readJson(file);
}

export function loadReleaseGates() {
  return readJson(RELEASE_GATES_PATH);
}

export function getReleaseGate(releaseVersion) {
  const gates = loadReleaseGates();
  const release = gates.releases?.[releaseVersion];
  if (!release) throw new Error(`No release gate configured for ${releaseVersion}`);
  return {
    ...release,
    releaseVersion,
    auditVersion: gates.auditVersion,
    allowedReleaseStates: gates.allowedReleaseStates,
    audits: gates.audits,
  };
}

export function validateChecklist(checklist) {
  const errors = [];
  if (!checklist || typeof checklist !== "object") return { valid: false, errors: ["Checklist is not an object"] };
  for (const field of ["schemaVersion", "auditId", "auditVersion", "title", "objective", "mandatoryFrom", "checks", "evidenceRequirements", "releaseRule"]) {
    if (checklist[field] === undefined) errors.push(`Missing field: ${field}`);
  }
  if (checklist.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (!/^AUDIT-[1-9]$/.test(checklist.auditId ?? "")) errors.push("auditId must match AUDIT-1..AUDIT-9");
  if (!Array.isArray(checklist.checks) || checklist.checks.length === 0) errors.push("checks must be a non-empty array");
  const ids = new Set();
  for (const check of checklist.checks ?? []) {
    for (const field of ["id", "title", "mandatory", "automation", "requiresEvidence", "procedure", "passCriteria"]) {
      if (check[field] === undefined) errors.push(`${check.id ?? "?"}: missing ${field}`);
    }
    if (ids.has(check.id)) errors.push(`Duplicate check id: ${check.id}`);
    ids.add(check.id);
    if (!["automated", "manual", "mixed"].includes(check.automation)) errors.push(`${check.id}: invalid automation`);
    if (!Array.isArray(check.requiresEvidence)) errors.push(`${check.id}: requiresEvidence must be an array`);
  }
  return { valid: errors.length === 0, errors };
}

export function validateReleaseGates(gates) {
  const errors = [];
  if (gates?.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (!Array.isArray(gates?.allowedReleaseStates) || gates.allowedReleaseStates.join(",") !== ALLOWED_RELEASE_STATES.join(",")) {
    errors.push(`allowedReleaseStates must be exactly ${ALLOWED_RELEASE_STATES.join(", ")}`);
  }
  for (let i = 1; i <= 9; i++) {
    const id = `AUDIT-${i}`;
    if (!gates?.audits?.[id]) errors.push(`Missing audit metadata: ${id}`);
  }
  const expected = {
    "1.4.0": ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8", "AUDIT-9"],
    "1.5.0": ["AUDIT-2", "AUDIT-4", "AUDIT-5", "AUDIT-6", "AUDIT-8", "AUDIT-9"],
    "1.6.0": ["AUDIT-6", "AUDIT-7", "AUDIT-8", "AUDIT-9"],
    "1.7.0": ["AUDIT-4", "AUDIT-5", "AUDIT-6", "AUDIT-7", "AUDIT-8", "AUDIT-9"],
    "1.8.0": ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-4", "AUDIT-5", "AUDIT-6", "AUDIT-7", "AUDIT-8", "AUDIT-9"],
  };
  for (const [version, audits] of Object.entries(expected)) {
    const release = gates?.releases?.[version];
    if (!release) {
      errors.push(`Missing release gate: ${version}`);
      continue;
    }
    if (JSON.stringify(release.mandatoryAudits) !== JSON.stringify(audits)) {
      errors.push(`${version}: mandatoryAudits must be ${audits.join(", ")}`);
    }
    if (version === "1.8.0" && release.familyBeta !== true) errors.push("1.8.0 must set familyBeta=true");
    if (version !== "1.8.0" && release.familyBeta !== false) errors.push(`${version} must set familyBeta=false`);
  }
  return { valid: errors.length === 0, errors };
}

export function runCommand(label, command, args, options = {}) {
  const started = Date.now();
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    shell: process.platform === "win32",
    encoding: "utf8",
    timeout: options.timeoutMs ?? 300000,
    maxBuffer: 50 * 1024 * 1024,
    env: { ...process.env, ...(options.env ?? {}) },
  });
  const durationMs = Date.now() - started;
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const exitCode = result.status;
  const ok = exitCode === 0 && !result.error;
  let logPath = null;
  let logSha256 = null;
  if (options.logPath) {
    ensureDir(path.dirname(options.logPath));
    const body = [
      `# ${label}`,
      `command: ${command} ${args.join(" ")}`,
      `cwd: ${options.cwd ?? ROOT}`,
      `startedAt: ${new Date(started).toISOString()}`,
      `durationMs: ${durationMs}`,
      `exitCode: ${exitCode}`,
      `signal: ${result.signal ?? "none"}`,
      `error: ${result.error?.message ?? "none"}`,
      "",
      "--- stdout ---",
      stdout,
      "--- stderr ---",
      stderr,
      "",
    ].join("\n");
    writeText(options.logPath, body);
    logPath = options.logPath;
    logSha256 = sha256File(logPath);
  }
  return {
    label,
    command,
    args,
    ok,
    exitCode,
    signal: result.signal ?? null,
    error: result.error?.message ?? null,
    durationMs,
    stdout,
    stderr,
    logPath,
    logSha256,
  };
}

export function parseTestResults(output) {
  const results = [];
  for (const rawLine of String(output ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^([✔✖])\s+(.+)$/);
    if (!match) continue;
    const name = match[2].replace(/\s+\(\d+(?:\.\d+)?ms\)\s*$/, "").trim();
    if (!name) continue;
    results.push({ name, passed: match[1] === "✔" });
  }
  return results;
}

export function findTestResults(tests, testNames) {
  const matched = [];
  const missing = [];
  const failed = [];
  for (const wanted of testNames ?? []) {
    const exact = tests.find((t) => t.name === wanted);
    const found = exact ?? tests.find((t) => t.name.includes(wanted) || wanted.includes(t.name));
    if (!found) {
      missing.push(wanted);
      continue;
    }
    matched.push(found);
    if (!found.passed) failed.push(found);
  }
  return { ok: missing.length === 0 && failed.length === 0, matched, missing, failed };
}

export function countCheckStatuses(checks) {
  return {
    passed: checks.filter((c) => c.status === "passed").length,
    failed: checks.filter((c) => c.status === "failed").length,
    blocked: checks.filter((c) => c.status === "blocked").length,
    notTested: checks.filter((c) => c.status === "not-tested").length,
  };
}

export function computeAuditStatus(checks) {
  const mandatory = checks.filter((c) => c.mandatory !== false);
  const considered = mandatory.length > 0 ? mandatory : checks;
  if (considered.length === 0) return "not-tested";
  if (considered.some((c) => c.status === "failed")) return "failed";
  if (considered.some((c) => c.status === "blocked")) return "blocked";
  if (considered.some((c) => c.status === "not-tested")) return "not-tested";
  return "passed";
}

export function computeVerificationFlags(checklist, checks) {
  const flags = {};
  for (const [flag, ids] of Object.entries(checklist.verificationFlags ?? {})) {
    flags[flag] = ids.every((id) => checks.find((c) => c.id === id)?.status === "passed");
  }
  return flags;
}

export function makeEvidence({ type, description, path: evidencePath = null, sha256 = null, capturedAt = null }) {
  return {
    type,
    description,
    path: evidencePath,
    sha256,
    capturedAt: capturedAt ?? nowIso(),
  };
}

export function makeCheckResult(check, fields = {}) {
  return {
    id: check.id,
    title: check.title,
    mandatory: check.mandatory !== false,
    automation: check.automation,
    status: fields.status ?? "not-tested",
    summary: fields.summary ?? "Not yet executed.",
    details: fields.details ?? [],
    evidence: fields.evidence ?? [],
    reproductionSteps: fields.reproductionSteps ?? [],
    severity: fields.severity ?? null,
    realDevice: fields.realDevice ?? false,
    simulated: fields.simulated ?? false,
    metrics: fields.metrics ?? {},
    updatedAt: fields.updatedAt ?? nowIso(),
  };
}

export function createEmptyResult({ checklist, releaseVersion, appVersion, environment }) {
  const checks = checklist.checks.map((check) => makeCheckResult(check, { status: "not-tested", summary: "Not yet executed." }));
  const result = {
    schemaVersion: 1,
    auditId: checklist.auditId,
    auditVersion: checklist.auditVersion,
    title: checklist.title,
    releaseVersion,
    appVersion,
    status: computeAuditStatus(checks),
    testType: checklist.auditId === "AUDIT-3" ? "mixed" : "automated-and-manual",
    executedAt: nowIso(),
    startedAt: nowIso(),
    finishedAt: nowIso(),
    executedBy: "audit-runner",
    environment,
    checks,
    evidence: [],
    failures: [],
    knownLimitations: [],
    outstandingRisks: [],
    artifacts: [],
    notes: "",
    metadata: {},
  };
  if (checklist.verificationFlags) result.verificationFlags = computeVerificationFlags(checklist, checks);
  if (checklist.auditId === "AUDIT-3") result.testClassification = { realAgent: [], simulated: [] };
  return result;
}

function isIsoDate(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function evidenceCovers(evidence, requiredTypes) {
  const types = new Set((evidence ?? []).map((e) => e.type));
  return (requiredTypes ?? []).every((type) => types.has(type));
}

export function validateAuditResult(result, checklist) {
  const errors = [];
  const warnings = [];
  if (!result || typeof result !== "object") return { valid: false, errors: ["Result is not an object"], warnings };
  if (result.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (result.auditId !== checklist.auditId) errors.push(`auditId must be ${checklist.auditId}`);
  if (result.auditVersion !== checklist.auditVersion) errors.push(`auditVersion must be ${checklist.auditVersion}`);
  if (result.title !== checklist.title) errors.push(`title must be ${checklist.title}`);
  if (typeof result.releaseVersion !== "string" || !result.releaseVersion) errors.push("releaseVersion is required");
  if (typeof result.appVersion !== "string" || !result.appVersion) errors.push("appVersion is required");
  if (!ALLOWED_AUDIT_STATUSES.includes(result.status)) errors.push(`status must be one of ${ALLOWED_AUDIT_STATUSES.join(", ")}`);
  if (!isIsoDate(result.executedAt)) errors.push("executedAt must be an ISO date");
  if (!result.environment || typeof result.environment !== "object" || Object.keys(result.environment).length === 0) errors.push("environment is required");
  if (!Array.isArray(result.checks)) errors.push("checks must be an array");
  if (!Array.isArray(result.knownLimitations)) errors.push("knownLimitations must be an array");
  if (!Array.isArray(result.outstandingRisks)) errors.push("outstandingRisks must be an array");
  if (result.failures !== undefined && !Array.isArray(result.failures)) errors.push("failures must be an array");

  const checklistIds = checklist.checks.map((c) => c.id);
  const resultIds = (result.checks ?? []).map((c) => c.id);
  for (const id of checklistIds) {
    if (!resultIds.includes(id)) errors.push(`Missing check result: ${id}`);
  }
  for (const id of resultIds) {
    if (!checklistIds.includes(id)) errors.push(`Unknown check result: ${id}`);
  }
  if (new Set(resultIds).size !== resultIds.length) errors.push("Duplicate check result ids");

  for (const check of result.checks ?? []) {
    const spec = checklist.checks.find((c) => c.id === check.id);
    if (!spec) continue;
    if (check.title !== spec.title) errors.push(`${check.id}: title must match checklist`);
    if (check.mandatory !== (spec.mandatory !== false)) errors.push(`${check.id}: mandatory must match checklist`);
    if (check.automation !== spec.automation) errors.push(`${check.id}: automation must match checklist`);
    if (!ALLOWED_AUDIT_STATUSES.includes(check.status)) errors.push(`${check.id}: invalid status`);
    if (typeof check.summary !== "string" || !check.summary.trim()) errors.push(`${check.id}: summary is required`);
    if (!Array.isArray(check.evidence)) errors.push(`${check.id}: evidence must be an array`);
    if (!isIsoDate(check.updatedAt)) errors.push(`${check.id}: updatedAt must be an ISO date`);
    if (check.status === "passed") {
      if (!Array.isArray(check.evidence) || check.evidence.length === 0) errors.push(`${check.id}: passed checks require evidence`);
      if (!evidenceCovers(check.evidence, spec.requiresEvidence)) {
        errors.push(`${check.id}: passed check evidence must include types: ${(spec.requiresEvidence ?? []).join(", ")}`);
      }
    }
    if (check.status === "failed") {
      if (!ALLOWED_SEVERITIES.includes(check.severity)) errors.push(`${check.id}: failed check requires severity`);
      if (!Array.isArray(check.reproductionSteps) || check.reproductionSteps.length === 0) {
        errors.push(`${check.id}: failed check requires reproductionSteps`);
      }
      const failure = (result.failures ?? []).find((f) => f.checkId === check.id);
      if (!failure) errors.push(`${check.id}: failed check requires a matching failures entry`);
      else {
        if (failure.severity !== check.severity) errors.push(`${check.id}: failure severity must match check severity`);
        if (!Array.isArray(failure.reproductionSteps) || failure.reproductionSteps.length === 0) {
          errors.push(`${check.id}: failure entry requires reproductionSteps`);
        }
      }
    }
    if (check.status !== "failed" && check.severity !== null && check.severity !== undefined) {
      errors.push(`${check.id}: severity must be null unless status is failed`);
    }
    if (check.status === "blocked" && !check.summary.trim()) errors.push(`${check.id}: blocked check requires a reason in summary`);
    if (check.status === "not-tested" && !check.summary.trim()) errors.push(`${check.id}: not-tested check requires a summary`);
  }

  if (checklist.auditId === "AUDIT-1") {
    const check11 = (result.checks ?? []).find((c) => c.id === "1.1");
    if (check11?.status === "passed" && check11.realDevice !== true) {
      errors.push("1.1: passed requires realDevice=true (separate physical Windows PC)");
    }
  }

  if (checklist.verificationFlags) {
    const computed = computeVerificationFlags(checklist, result.checks ?? []);
    if (!result.verificationFlags || typeof result.verificationFlags !== "object") {
      errors.push("verificationFlags is required for Audit 2");
    } else {
      for (const flag of Object.keys(checklist.verificationFlags)) {
        if (result.verificationFlags[flag] !== computed[flag]) {
          errors.push(`verificationFlags.${flag} must be ${computed[flag]} based on checks; never infer one flag from another`);
        }
      }
    }
  }

  if (checklist.auditId === "AUDIT-3") {
    const tc = result.testClassification;
    if (!tc || !Array.isArray(tc.realAgent) || !Array.isArray(tc.simulated)) {
      errors.push("testClassification.realAgent and testClassification.simulated arrays are required for Audit 3");
    } else {
      const check32 = (result.checks ?? []).find((c) => c.id === "3.2");
      if (check32?.status === "passed") {
        const agents = new Set(tc.realAgent.map((r) => r.agent).filter(Boolean));
        if (tc.realAgent.length < 3 || agents.size < 3) {
          errors.push("3.2 passed requires at least three distinct real agent implementations in testClassification.realAgent");
        }
      }
      const check312 = (result.checks ?? []).find((c) => c.id === "3.12");
      if (check312?.status === "passed" && (tc.realAgent.length === 0 || tc.simulated.length === 0)) {
        errors.push("3.12 passed requires both realAgent and simulated test entries");
      }
    }
  }

  const computedStatus = computeAuditStatus(result.checks ?? []);
  if (result.status !== computedStatus) {
    errors.push(`status must be ${computedStatus} based on mandatory checks, got ${result.status}`);
  }
  return { valid: errors.length === 0, errors, warnings };
}

export function validateCertification(cert, gate) {
  const errors = [];
  const warnings = [];
  if (!cert || typeof cert !== "object") return { valid: false, errors: ["Certification is not an object"], warnings };
  for (const field of [
    "schemaVersion", "certificationId", "releaseVersion", "appVersion", "auditVersion", "generatedAt",
    "environment", "mandatoryAudits", "audits", "coverage", "passedChecks", "failedChecks",
    "blockedChecks", "notTestedChecks", "knownLimitations", "outstandingRisks", "artifactHashes",
    "codeSigning", "decision", "decisionReasons", "familyBetaReady", "familyBetaReasons",
  ]) {
    if (cert[field] === undefined) errors.push(`Missing field: ${field}`);
  }
  if (cert.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (cert.releaseVersion !== gate.releaseVersion) errors.push(`releaseVersion must be ${gate.releaseVersion}`);
  if (cert.auditVersion !== gate.auditVersion) errors.push(`auditVersion must be ${gate.auditVersion}`);
  if (!ALLOWED_RELEASE_STATES.includes(cert.decision)) errors.push(`decision must be one of ${ALLOWED_RELEASE_STATES.join(", ")}`);
  if (!isIsoDate(cert.generatedAt)) errors.push("generatedAt must be an ISO date");
  if (!Array.isArray(cert.mandatoryAudits) || JSON.stringify(cert.mandatoryAudits) !== JSON.stringify(gate.mandatoryAudits)) {
    errors.push(`mandatoryAudits must be ${gate.mandatoryAudits.join(", ")}`);
  }
  if (!Array.isArray(cert.audits)) errors.push("audits must be an array");
  for (const id of gate.mandatoryAudits) {
    const found = (cert.audits ?? []).filter((a) => a.auditId === id);
    if (found.length !== 1) errors.push(`audits must include exactly one entry for ${id}`);
  }
  for (const key of ["passedChecks", "failedChecks", "blockedChecks", "notTestedChecks", "knownLimitations", "outstandingRisks", "artifactHashes", "decisionReasons", "familyBetaReasons"]) {
    if (!Array.isArray(cert[key])) errors.push(`${key} must be an array`);
  }
  const coverage = cert.coverage ?? {};
  const counts = {
    passed: (cert.passedChecks ?? []).length,
    failed: (cert.failedChecks ?? []).length,
    blocked: (cert.blockedChecks ?? []).length,
    notTested: (cert.notTestedChecks ?? []).length,
  };
  for (const key of ["passed", "failed", "blocked", "notTested"]) {
    if (coverage[key] !== counts[key]) errors.push(`coverage.${key} must equal ${key}Checks length (${counts[key]})`);
  }
  if (coverage.checks !== counts.passed + counts.failed + counts.blocked + counts.notTested) {
    errors.push("coverage.checks must equal the sum of passed/failed/blocked/notTested checks");
  }
  if (coverage.audits !== (cert.audits ?? []).length) errors.push("coverage.audits must equal audits length");
  if (!cert.environment || typeof cert.environment !== "object" || Object.keys(cert.environment).length === 0) errors.push("environment is required");
  if (!cert.codeSigning || typeof cert.codeSigning.status !== "string" || typeof cert.codeSigning.details !== "string") {
    errors.push("codeSigning.status and codeSigning.details are required");
  }
  if (typeof cert.familyBetaReady !== "boolean") errors.push("familyBetaReady must be a boolean");
  if (!Array.isArray(cert.decisionReasons) || cert.decisionReasons.length === 0) errors.push("decisionReasons must be non-empty");

  const criticalFailures = (cert.failedChecks ?? []).filter((c) => c.severity === "critical");
  if (criticalFailures.length > 0 && cert.decision !== "FAILED") {
    errors.push("decision must be FAILED when a critical failure exists");
  }
  if (cert.decision === "FAILED" && criticalFailures.length === 0) {
    errors.push("decision FAILED requires at least one critical failure");
  }
  if (cert.decision === "PASS") {
    if (counts.failed || counts.blocked || counts.notTested) errors.push("PASS requires zero failed, blocked, and not-tested checks");
    if (cert.acceptedLimitations) errors.push("PASS must not have acceptedLimitations");
    if ((cert.knownLimitations ?? []).length || (cert.outstandingRisks ?? []).length) {
      errors.push("PASS requires no known limitations or outstanding risks; use CONDITIONAL with explicit acceptance");
    }
  }
  if (cert.decision === "CONDITIONAL") {
    if (counts.failed || counts.blocked || counts.notTested) errors.push("CONDITIONAL requires zero failed, blocked, and not-tested checks");
    const accepted = cert.acceptedLimitations;
    if (!accepted || !accepted.acceptedBy || !accepted.acceptedAt || !accepted.reason) {
      errors.push("CONDITIONAL requires acceptedLimitations with acceptedBy, acceptedAt, and reason");
    }
    if ((cert.knownLimitations ?? []).length === 0 && (cert.outstandingRisks ?? []).length === 0) {
      errors.push("CONDITIONAL requires at least one documented limitation or outstanding risk");
    }
  }
  if (cert.decision === "BLOCKED" && criticalFailures.length > 0) {
    errors.push("BLOCKED cannot be used when a critical failure exists; use FAILED");
  }
  if (cert.decision === "PASS" || cert.decision === "CONDITIONAL") {
    for (const artifact of cert.artifactHashes ?? []) {
      if (!artifact.exists || !artifact.sha256) errors.push(`Release artifact missing hash: ${artifact.name}`);
    }
    for (const audit of cert.audits ?? []) {
      if (audit.status !== "passed") errors.push(`${audit.auditId} must be passed for ${cert.decision}`);
    }
  }
  if (gate.familyBeta) {
    if (cert.familyBetaReady) {
      const audit1 = (cert.audits ?? []).find((a) => a.auditId === "AUDIT-1");
      if (!audit1 || audit1.status !== "passed") errors.push("familyBetaReady requires Audit 1 passed");
      for (const id of gate.familyBetaRequires ?? []) {
        const audit = (cert.audits ?? []).find((a) => a.auditId === id);
        if (!audit || audit.status !== "passed") errors.push(`familyBetaReady requires ${id} passed`);
      }
      if (cert.decision !== "PASS" && cert.decision !== "CONDITIONAL") {
        errors.push("familyBetaReady requires PASS or CONDITIONAL release decision");
      }
    } else if (cert.decision === "PASS" || cert.decision === "CONDITIONAL") {
      errors.push("Family Beta release cannot be PASS/CONDITIONAL while familyBetaReady is false");
    }
  }
  return { valid: errors.length === 0, errors, warnings };
}

export function computeCertificationDecision({
  releaseVersion,
  gate,
  auditResults,
  acceptedLimitations = null,
  artifacts = [],
  codeSigning = { status: "unknown", details: "Not checked" },
  environment,
  checklists = null,
  generatedAt = nowIso(),
  certificationId = null,
}) {
  const checklistMap = checklists ?? new Map(loadChecklists().map((c) => [c.auditId, c]));
  const mandatoryAudits = gate.mandatoryAudits ?? [];
  const byId = new Map(auditResults.map((r) => [r.auditId, r]));
  const missingAudits = [];
  const invalidAudits = [];
  const audits = [];
  const allChecks = [];

  for (const auditId of mandatoryAudits) {
    if (auditId === "AUDIT-9") continue;
    const result = byId.get(auditId);
    if (!result) {
      missingAudits.push(auditId);
      audits.push({
        auditId,
        title: gate.audits?.[auditId]?.title ?? auditId,
        status: "blocked",
        resultPath: null,
        sha256: null,
        checks: { passed: 0, failed: 0, blocked: 0, notTested: 0 },
        missing: true,
      });
      continue;
    }
    const checklist = checklistMap.get(auditId);
    const validation = checklist ? validateAuditResult(result, checklist) : { valid: false, errors: [`Missing checklist for ${auditId}`] };
    if (!validation.valid) invalidAudits.push({ auditId, errors: validation.errors });
    const counts = countCheckStatuses(result.checks ?? []);
    audits.push({
      auditId,
      title: result.title,
      status: result.status,
      resultPath: result.__path ?? null,
      sha256: result.__sha256 ?? null,
      checks: counts,
      ...(validation.valid ? {} : { validationErrors: validation.errors }),
    });
    for (const check of result.checks ?? []) {
      if (check.mandatory !== false) allChecks.push({ ...check, auditId });
    }
  }

  const passedChecks = allChecks.filter((c) => c.status === "passed");
  const failedChecks = allChecks.filter((c) => c.status === "failed");
  const blockedChecks = allChecks.filter((c) => c.status === "blocked");
  const notTestedChecks = allChecks.filter((c) => c.status === "not-tested");
  const criticalFailures = failedChecks.filter((c) => c.severity === "critical");
  const nonCriticalFailures = failedChecks.filter((c) => c.severity !== "critical");
  const knownLimitations = [...new Set(auditResults.flatMap((r) => r.knownLimitations ?? []))];
  const outstandingRisks = [...new Set(auditResults.flatMap((r) => r.outstandingRisks ?? []))];

  const decisionReasons = [];
  let decision = "PASS";
  if (criticalFailures.length > 0) {
    decision = "FAILED";
    decisionReasons.push(`Critical failure(s): ${criticalFailures.map((c) => `${c.auditId}/${c.id}`).join(", ")}`);
  } else if (missingAudits.length > 0 || invalidAudits.length > 0) {
    decision = "BLOCKED";
    if (missingAudits.length) decisionReasons.push(`Missing mandatory audit result(s): ${missingAudits.join(", ")}`);
    if (invalidAudits.length) decisionReasons.push(`Invalid mandatory audit result(s): ${invalidAudits.map((a) => a.auditId).join(", ")}`);
  } else if (nonCriticalFailures.length > 0) {
    decision = "BLOCKED";
    decisionReasons.push(`Failed mandatory check(s): ${nonCriticalFailures.map((c) => `${c.auditId}/${c.id}`).join(", ")}`);
  } else if (blockedChecks.length > 0 || notTestedChecks.length > 0) {
    decision = "BLOCKED";
    if (blockedChecks.length) decisionReasons.push(`${blockedChecks.length} mandatory check(s) blocked: ${blockedChecks.map((c) => `${c.auditId}/${c.id}`).join(", ")}`);
    if (notTestedChecks.length) decisionReasons.push(`${notTestedChecks.length} mandatory check(s) not tested: ${notTestedChecks.map((c) => `${c.auditId}/${c.id}`).join(", ")}`);
  } else if (knownLimitations.length > 0 || outstandingRisks.length > 0) {
    const accepted = acceptedLimitations && acceptedLimitations.acceptedBy && acceptedLimitations.acceptedAt && acceptedLimitations.reason;
    if (accepted) {
      decision = "CONDITIONAL";
      decisionReasons.push("All mandatory checks passed; noncritical limitations/risks explicitly accepted.");
    } else {
      decision = "BLOCKED";
      decisionReasons.push("All mandatory checks passed, but noncritical limitations/risks require explicit acceptance for CONDITIONAL release.");
    }
  } else {
    decision = "PASS";
    decisionReasons.push("All mandatory checks passed with no known limitations or outstanding risks.");
  }

  let familyBetaReady = false;
  const familyBetaReasons = [];
  if (gate.familyBeta) {
    const audit1 = byId.get("AUDIT-1");
    const check11 = audit1?.checks?.find((c) => c.id === "1.1");
    const realDeviceOk = Boolean(
      check11 &&
      check11.status === "passed" &&
      check11.realDevice === true &&
      Array.isArray(check11.evidence) &&
      check11.evidence.length > 0
    );
    if (!realDeviceOk) {
      familyBetaReasons.push("Audit 1 check 1.1 must pass on a separate physical Windows PC with realDevice=true and evidence.");
    }
    const required = gate.familyBetaRequires ?? ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8", "AUDIT-9"];
    for (const id of required) {
      if (id === "AUDIT-9") continue;
      const result = byId.get(id);
      if (!result || result.status !== "passed") familyBetaReasons.push(`${id} must pass for Family Beta.`);
    }
    familyBetaReady = familyBetaReasons.length === 0 && (decision === "PASS" || decision === "CONDITIONAL");
    if (!familyBetaReady && decision !== "FAILED") {
      decision = "BLOCKED";
      decisionReasons.push(...familyBetaReasons);
    }
  }

  const coverage = {
    audits: audits.length,
    checks: allChecks.length,
    passed: passedChecks.length,
    failed: failedChecks.length,
    blocked: blockedChecks.length,
    notTested: notTestedChecks.length,
  };

  return {
    schemaVersion: 1,
    certificationId: certificationId ?? `CERT-${releaseVersion}-${generatedAt.replace(/[:.]/g, "-")}`,
    releaseVersion,
    appVersion: environment?.appVersion ?? getAppVersion(),
    auditVersion: gate.auditVersion,
    generatedAt,
    generatedBy: "audit-runner",
    environment,
    mandatoryAudits,
    audits,
    coverage,
    passedChecks,
    failedChecks,
    blockedChecks,
    notTestedChecks,
    knownLimitations,
    outstandingRisks,
    artifactHashes: artifacts,
    codeSigning,
    decision,
    decisionReasons,
    familyBetaReady,
    familyBetaReasons,
    acceptedLimitations: acceptedLimitations ?? null,
    auditReportPath: null,
    auditReportSha256: null,
  };
}

export function buildAudit9Result({ certification, gate, checklist, environment }) {
  const checks = [];
  const add = (id, status, summary, evidence = [], details = []) => {
    const spec = checklist.checks.find((c) => c.id === id);
    checks.push(makeCheckResult(spec, { status, summary, evidence, details }));
  };
  const fileEvidence = (desc) => makeEvidence({ type: "file", description: desc });
  const envEvidence = makeEvidence({
    type: "environment",
    description: `${environment.hostname} / ${environment.platform} ${environment.osRelease} / Node ${environment.nodeVersion} / app ${environment.appVersion}`,
  });
  const artifactsReady = (certification.artifactHashes ?? []).length > 0 && (certification.artifactHashes ?? []).every((a) => a.exists && a.sha256);
  const hasBlocking = (certification.failedChecks ?? []).length > 0 || (certification.blockedChecks ?? []).length > 0 || (certification.notTestedChecks ?? []).length > 0;
  const critical = (certification.failedChecks ?? []).some((c) => c.severity === "critical");
  const decisionConsistent = critical
    ? certification.decision === "FAILED"
    : hasBlocking
      ? certification.decision === "BLOCKED" || certification.decision === "FAILED"
      : certification.decision === "PASS" || certification.decision === "CONDITIONAL";

  add("9.1", certification.certificationId && certification.releaseVersion && certification.auditVersion ? "passed" : "failed",
    "Certification identifier, release version, and audit version are recorded.",
    [fileEvidence("certification.json identifier/version fields")]);
  add("9.2", environment && environment.hostname && environment.platform && environment.nodeVersion && environment.appVersion ? "passed" : "failed",
    "Test environment is recorded.", [envEvidence]);
  add("9.3", certification.coverage ? "passed" : "failed",
    "Mandatory audits and check coverage are recorded.", [fileEvidence("certification.json coverage")]);
  add("9.4", Array.isArray(certification.passedChecks) ? "passed" : "failed",
    `${(certification.passedChecks ?? []).length} passed check(s) recorded.`, [fileEvidence("certification.json passedChecks")]);
  add("9.5", Array.isArray(certification.failedChecks) ? "passed" : "failed",
    `${(certification.failedChecks ?? []).length} failed check(s) recorded.`, [fileEvidence("certification.json failedChecks")]);
  add("9.6", Array.isArray(certification.blockedChecks) ? "passed" : "failed",
    `${(certification.blockedChecks ?? []).length} blocked check(s) recorded.`, [fileEvidence("certification.json blockedChecks")]);
  add("9.7", Array.isArray(certification.notTestedChecks) ? "passed" : "failed",
    `${(certification.notTestedChecks ?? []).length} not-tested check(s) recorded.`, [fileEvidence("certification.json notTestedChecks")]);
  add("9.8", Array.isArray(certification.knownLimitations) ? "passed" : "failed",
    `${(certification.knownLimitations ?? []).length} known limitation(s) recorded.`, [fileEvidence("certification.json knownLimitations")]);
  add("9.9", Array.isArray(certification.outstandingRisks) ? "passed" : "failed",
    `${(certification.outstandingRisks ?? []).length} outstanding risk(s) recorded.`, [fileEvidence("certification.json outstandingRisks")]);
  if (artifactsReady) {
    add("9.10", "passed", "Release artifact SHA-256 hashes are recorded.", [
      makeEvidence({ type: "hash", description: "Release artifact SHA-256 hashes" }),
      fileEvidence("certification.json artifactHashes"),
    ]);
  } else {
    add("9.10", "blocked", `Release artifacts for ${certification.releaseVersion} are not built; hashes unavailable.`);
  }
  add("9.11", ALLOWED_RELEASE_STATES.includes(certification.decision) && (certification.decisionReasons ?? []).length > 0 ? "passed" : "failed",
    `Final release decision is ${certification.decision}.`, [fileEvidence("certification.json decision")]);
  add("9.12", ALLOWED_RELEASE_STATES.includes(certification.decision) ? "passed" : "failed",
    "Decision uses an allowed release state.", [fileEvidence("certification.json decision")]);
  add("9.13", decisionConsistent ? "passed" : "failed",
    decisionConsistent
      ? "Decision is consistent with check results; blocked/not-tested checks were not converted into passes."
      : "Decision is inconsistent with check results; blocked/not-tested/failed checks must not be converted into passes.",
    [fileEvidence("certification.json decision consistency"), makeEvidence({ type: "review", description: "Decision consistency review" })]);

  const status = computeAuditStatus(checks);
  return {
    schemaVersion: 1,
    auditId: "AUDIT-9",
    auditVersion: checklist.auditVersion,
    title: checklist.title,
    releaseVersion: certification.releaseVersion,
    appVersion: certification.appVersion,
    status,
    testType: "automated",
    executedAt: nowIso(),
    startedAt: nowIso(),
    finishedAt: nowIso(),
    executedBy: "audit-runner",
    environment,
    checks,
    evidence: [],
    failures: [],
    knownLimitations: certification.knownLimitations ?? [],
    outstandingRisks: certification.outstandingRisks ?? [],
    artifacts: certification.artifactHashes ?? [],
    notes: "Generated by audit:certify from mandatory audit results.",
    metadata: { generatedBy: "certify", certificationId: certification.certificationId },
  };
}

export function finalizeCertification({ draft, gate, audit9Result }) {
  const audit9Counts = countCheckStatuses(audit9Result.checks);
  const audits = [
    ...draft.audits,
    {
      auditId: "AUDIT-9",
      title: audit9Result.title,
      status: audit9Result.status,
      resultPath: audit9Result.__path ?? null,
      sha256: audit9Result.__sha256 ?? null,
      checks: audit9Counts,
    },
  ];
  const passedChecks = [...draft.passedChecks, ...audit9Result.checks.filter((c) => c.status === "passed").map((c) => ({ ...c, auditId: "AUDIT-9" }))];
  const failedChecks = [...draft.failedChecks, ...audit9Result.checks.filter((c) => c.status === "failed").map((c) => ({ ...c, auditId: "AUDIT-9" }))];
  const blockedChecks = [...draft.blockedChecks, ...audit9Result.checks.filter((c) => c.status === "blocked").map((c) => ({ ...c, auditId: "AUDIT-9" }))];
  const notTestedChecks = [...draft.notTestedChecks, ...audit9Result.checks.filter((c) => c.status === "not-tested").map((c) => ({ ...c, auditId: "AUDIT-9" }))];
  const coverage = {
    audits: audits.length,
    checks: passedChecks.length + failedChecks.length + blockedChecks.length + notTestedChecks.length,
    passed: passedChecks.length,
    failed: failedChecks.length,
    blocked: blockedChecks.length,
    notTested: notTestedChecks.length,
  };
  let decision = draft.decision;
  const decisionReasons = [...draft.decisionReasons];
  let familyBetaReady = draft.familyBetaReady;
  const familyBetaReasons = [...draft.familyBetaReasons];
  if (audit9Result.status !== "passed") {
    const audit9Issues = audit9Result.checks.filter((c) => c.status !== "passed").map((c) => `AUDIT-9/${c.id}`);
    const reason = `Audit 9 release certification is not complete: ${audit9Issues.join(", ")}.`;
    if (!decisionReasons.includes(reason)) decisionReasons.push(reason);
    if (decision === "PASS" || decision === "CONDITIONAL") {
      decision = "BLOCKED";
      if (gate.familyBeta) {
        familyBetaReady = false;
        familyBetaReasons.push("Audit 9 must pass for Family Beta.");
      }
    }
  }
  return {
    ...draft,
    audits,
    coverage,
    passedChecks,
    failedChecks,
    blockedChecks,
    notTestedChecks,
    decision,
    decisionReasons,
    familyBetaReady,
    familyBetaReasons,
  };
}

export function renderCertificationMarkdown(cert) {
  const lines = [];
  lines.push(`# MashForge ${cert.releaseVersion} Release Audit Certification`);
  lines.push("");
  lines.push(`**Decision: ${cert.decision}**`);
  lines.push("");
  lines.push(`- Certification ID: ${cert.certificationId}`);
  lines.push(`- Release version: ${cert.releaseVersion}`);
  lines.push(`- App version audited: ${cert.appVersion}`);
  lines.push(`- Audit version: ${cert.auditVersion}`);
  lines.push(`- Generated at: ${cert.generatedAt}`);
  lines.push(`- Family Beta ready: ${cert.familyBetaReady ? "yes" : "no"}`);
  lines.push("");
  lines.push("## Decision reasons");
  lines.push("");
  for (const reason of cert.decisionReasons ?? []) lines.push(`- ${reason}`);
  if ((cert.familyBetaReasons ?? []).length) {
    lines.push("");
    lines.push("## Family Beta reasons");
    lines.push("");
    for (const reason of cert.familyBetaReasons) lines.push(`- ${reason}`);
  }
  lines.push("");
  lines.push("## Test environment");
  lines.push("");
  lines.push("| Field | Value |");
  lines.push("| --- | --- |");
  for (const [key, value] of Object.entries(cert.environment ?? {})) {
    lines.push(`| ${key} | ${String(value).replace(/\|/g, "\\|")} |`);
  }
  lines.push("");
  lines.push("## Mandatory audits");
  lines.push("");
  lines.push("| Audit | Title | Status | Passed | Failed | Blocked | Not tested |");
  lines.push("| --- | --- | --- | ---: | ---: | ---: | ---: |");
  for (const audit of cert.audits ?? []) {
    const c = audit.checks ?? {};
    lines.push(`| ${audit.auditId} | ${audit.title} | ${audit.status} | ${c.passed ?? 0} | ${c.failed ?? 0} | ${c.blocked ?? 0} | ${c.notTested ?? 0} |`);
  }
  lines.push("");
  lines.push("## Coverage");
  lines.push("");
  lines.push(`- Audits: ${cert.coverage.audits}`);
  lines.push(`- Checks: ${cert.coverage.checks}`);
  lines.push(`- Passed: ${cert.coverage.passed}`);
  lines.push(`- Failed: ${cert.coverage.failed}`);
  lines.push(`- Blocked: ${cert.coverage.blocked}`);
  lines.push(`- Not tested: ${cert.coverage.notTested}`);
  lines.push("");
  const section = (title, items, render) => {
    lines.push(`## ${title}`);
    lines.push("");
    if (!items.length) lines.push("None.");
    else for (const item of items) lines.push(render(item));
    lines.push("");
  };
  section("Passed checks", cert.passedChecks ?? [], (c) => `- ${c.auditId}/${c.id}: ${c.title} — ${c.summary}`);
  section("Failed checks", cert.failedChecks ?? [], (c) => `- ${c.auditId}/${c.id}: ${c.title} — ${c.summary} (severity: ${c.severity})`);
  section("Blocked checks", cert.blockedChecks ?? [], (c) => `- ${c.auditId}/${c.id}: ${c.title} — ${c.summary}`);
  section("Not-tested checks", cert.notTestedChecks ?? [], (c) => `- ${c.auditId}/${c.id}: ${c.title} — ${c.summary}`);
  section("Known limitations", cert.knownLimitations ?? [], (l) => `- ${l}`);
  section("Outstanding risks", cert.outstandingRisks ?? [], (r) => `- ${r}`);
  lines.push("## Release artifact hashes");
  lines.push("");
  lines.push("| Artifact | Path | Exists | Size (bytes) | SHA-256 |");
  lines.push("| --- | --- | --- | ---: | --- |");
  for (const a of cert.artifactHashes ?? []) {
    lines.push(`| ${a.name} | ${a.path} | ${a.exists ? "yes" : "no"} | ${a.sizeBytes ?? "—"} | ${a.sha256 ?? "—"} |`);
  }
  lines.push("");
  lines.push("## Code signing");
  lines.push("");
  lines.push(`- Status: ${cert.codeSigning.status}`);
  lines.push(`- Details: ${cert.codeSigning.details}`);
  lines.push("");
  lines.push("## Accepted limitations");
  lines.push("");
  if (cert.acceptedLimitations) {
    lines.push(`- Accepted by: ${cert.acceptedLimitations.acceptedBy}`);
    lines.push(`- Accepted at: ${cert.acceptedLimitations.acceptedAt}`);
    lines.push(`- Reason: ${cert.acceptedLimitations.reason}`);
  } else {
    lines.push("None.");
  }
  lines.push("");
  return lines.join("\n");
}

export function renderProcedureMarkdown(checklist) {
  const lines = [];
  lines.push(`# ${checklist.auditId} — ${checklist.title}`);
  lines.push("");
  lines.push(`**Objective:** ${checklist.objective}`);
  lines.push("");
  lines.push(`- Audit version: ${checklist.auditVersion}`);
  lines.push(`- Mandatory from: ${checklist.mandatoryFrom}`);
  lines.push(`- Checks: ${checklist.checks.length}`);
  lines.push(`- Requires real second device: ${checklist.requiresRealSecondDevice ? "yes" : "no"}`);
  if (checklist.requiresLoadTesting) lines.push("- Requires real multi-machine/load testing: yes");
  if (checklist.requiresKnowledgeCore) lines.push("- Requires Knowledge Core implementation: yes");
  lines.push("");
  lines.push("## Evidence requirements");
  lines.push("");
  for (const item of checklist.evidenceRequirements) lines.push(`- ${item}`);
  lines.push("");
  lines.push("## Release rule");
  lines.push("");
  lines.push(checklist.releaseRule);
  lines.push("");
  lines.push("## Checks");
  lines.push("");
  lines.push("| ID | Check | Automation | Required evidence |");
  lines.push("| --- | --- | --- | --- |");
  for (const check of checklist.checks) {
    lines.push(`| ${check.id} | ${check.title} | ${check.automation} | ${check.requiresEvidence.join(", ")} |`);
  }
  lines.push("");
  for (const check of checklist.checks) {
    lines.push(`### ${check.id} — ${check.title}`);
    lines.push("");
    lines.push(`- Mandatory: ${check.mandatory ? "yes" : "no"}`);
    lines.push(`- Automation: ${check.automation}`);
    if (check.requiresRealSecondDevice) lines.push("- Requires real second device: yes");
    if (check.requiresRealGame) lines.push("- Requires real game: yes");
    if (check.requiresRealAgent) lines.push("- Requires real agent: yes");
    if (check.requiresLoadTesting) lines.push("- Requires real multi-machine/load testing: yes");
    if (check.requiresKnowledgeCore) lines.push("- Requires Knowledge Core: yes");
    if (check.requiresReleaseArtifacts) lines.push("- Requires release artifacts: yes");
    lines.push(`- Required evidence types: ${check.requiresEvidence.join(", ")}`);
    lines.push("");
    lines.push(`**Procedure:** ${check.procedure}`);
    lines.push("");
    lines.push(`**Pass criteria:** ${check.passCriteria}`);
    lines.push("");
    if (check.evidenceHints?.length) {
      lines.push("**Evidence hints:**");
      for (const hint of check.evidenceHints) lines.push(`- ${hint}`);
      lines.push("");
    }
    if (check.notes) {
      lines.push(`**Notes:** ${check.notes}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

function getWindowsFileVersion(fullPath) {
  if (process.platform !== "win32") return null;
  const escaped = fullPath.replace(/'/g, "''");
  const ps = `(Get-Item -LiteralPath '${escaped}').VersionInfo.FileVersion`;
  const res = spawnSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8", timeout: 30000 });
  if (res.status !== 0) return null;
  const value = (res.stdout ?? "").trim();
  return value || null;
}

export function scanReleaseArtifacts(releaseVersion, releaseDir = path.join(ROOT, "release")) {
  const expected = [
    { name: `MashForge-Setup-${releaseVersion}.exe`, path: `release/MashForge-Setup-${releaseVersion}.exe` },
    { name: `MashForge-Portable-${releaseVersion}.exe`, path: `release/MashForge-Portable-${releaseVersion}.exe` },
    { name: "MashForge.exe", path: "release/win-unpacked/MashForge.exe", checkVersion: true },
  ];
  const artifacts = expected.map((item) => {
    const full = path.join(ROOT, item.path);
    if (!fs.existsSync(full)) {
      return { name: item.name, path: item.path, exists: false, sizeBytes: null, sha256: null };
    }
    if (item.checkVersion) {
      const fileVersion = getWindowsFileVersion(full);
      if (fileVersion && !fileVersion.startsWith(releaseVersion)) {
        return {
          name: item.name,
          path: item.path,
          exists: false,
          sizeBytes: null,
          sha256: null,
          reason: `Existing file version ${fileVersion} does not match target release ${releaseVersion}`,
        };
      }
    }
    return {
      name: item.name,
      path: item.path,
      exists: true,
      sizeBytes: fs.statSync(full).size,
      sha256: sha256File(full),
    };
  });
  const existing = artifacts.filter((a) => a.exists);
  let codeSigning = { status: "unknown", details: `Release artifacts for ${releaseVersion} are not built; signing status unavailable.` };
  if (existing.length > 0) {
    if (process.platform !== "win32") {
      codeSigning = { status: "unknown", details: "Authenticode check requires Windows." };
    } else {
      const statuses = [];
      for (const artifact of existing) {
        const full = path.join(ROOT, artifact.path).replace(/'/g, "''");
        const ps = `$s = Get-AuthenticodeSignature -LiteralPath '${full}'; [pscustomobject]@{Status=$s.Status.ToString(); StatusMessage=$s.StatusMessage} | ConvertTo-Json -Compress`;
        const res = spawnSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8", timeout: 30000 });
        if (res.status === 0) {
          try {
            const parsed = JSON.parse((res.stdout ?? "").trim());
            statuses.push({ name: artifact.name, status: parsed.Status, message: parsed.StatusMessage });
          } catch {
            statuses.push({ name: artifact.name, status: "unknown", message: "Unable to parse Authenticode output" });
          }
        } else {
          statuses.push({ name: artifact.name, status: "unknown", message: (res.stderr ?? "").trim() || "Authenticode check failed" });
        }
      }
      const allValid = statuses.length > 0 && statuses.every((s) => s.status === "Valid");
      const allNotSigned = statuses.length > 0 && statuses.every((s) => s.status === "NotSigned");
      if (allValid) {
        codeSigning = { status: "signed", details: statuses.map((s) => `${s.name}: ${s.status}`).join("; ") };
      } else if (allNotSigned) {
        codeSigning = { status: "unsigned", details: `No code-signing certificate configured (${statuses.map((s) => `${s.name}: ${s.status}`).join("; ")})` };
      } else {
        codeSigning = { status: "unknown", details: statuses.map((s) => `${s.name}: ${s.status} (${s.message})`).join("; ") };
      }
    }
  }
  return { artifacts, codeSigning };
}

export function defaultLimitationsForAudit(auditId, releaseVersion, artifactsInfo = null) {
  const map = {
    "AUDIT-1": ["Family Beta requires a separate physical Windows PC; this environment does not provide one."],
    "AUDIT-2": ["In-game verification was recorded for The Witcher 3; other games were not verified in-game."],
    "AUDIT-3": ["Real-agent compatibility was verified with Codex CLI, OpenCode, and Aider against local Ollama qwen3.5:4b; other agents and providers are not covered."],
    "AUDIT-4": ["Two-device collaboration and hosting require two independent installations; localhost tests do not verify them."],
    "AUDIT-5": ["No real multi-machine load testing has been performed; the 256-player claim is not supported."],
    "AUDIT-6": ["Knowledge Core governance is not implemented in this release."],
    "AUDIT-7": ["Knowledge Core regression and reliability system is not implemented in this release."],
    "AUDIT-8": [
      "Portable build runs without installation and leaves no protocol/install directory, but it uses the shared %APPDATA%\\MashForge data directory rather than a portable-local data folder.",
      "Security hardening was verified by automated tests and probes; no independent third-party penetration test was performed.",
    ],
    "AUDIT-9": [`Release certification for ${releaseVersion} is BLOCKED until all mandatory audits pass.`],
  };
  const list = [...(map[auditId] ?? [])];
  if (auditId === "AUDIT-8" && artifactsInfo) {
    if (artifactsInfo.artifacts.some((a) => !a.exists)) {
      list.push(`Release artifacts for ${releaseVersion} are not built; installer and artifact-hash checks are blocked.`);
    }
    if (artifactsInfo.codeSigning.status === "unsigned") {
      list.push("Release artifacts are unsigned (no code-signing certificate configured).");
    }
  }
  return [...new Set(list)];
}

export function defaultRisksForAudit(auditId) {
  const map = {
    "AUDIT-1": ["Real second-device behavior is unverified."],
    "AUDIT-2": ["In-game behavior was verified only for The Witcher 3; other games remain unverified in-game."],
    "AUDIT-3": ["Agent interoperability was verified only for Codex CLI, OpenCode, and Aider against local Ollama; other agents and providers remain unverified."],
    "AUDIT-4": ["Two-device collaboration and hosting are unverified."],
    "AUDIT-5": ["Multiplayer capacity is unverified."],
    "AUDIT-6": ["Knowledge Core governance is unavailable."],
    "AUDIT-7": ["Knowledge Core regression safety is unavailable."],
    "AUDIT-8": [
      "Release artifacts are unsigned; Windows SmartScreen may warn users.",
      "Portable and installed builds share %APPDATA%\\MashForge data; running both against the same profile is not isolated.",
      "Security verification is not a guarantee that no vulnerabilities remain.",
    ],
    "AUDIT-9": ["Release is not certified."],
  };
  return [...(map[auditId] ?? [])];
}

export function mergeUnique(a, b) {
  return [...new Set([...(a ?? []), ...(b ?? [])])];
}

export function listAuditResults(resultsDir) {
  if (!fs.existsSync(resultsDir)) return [];
  return fs
    .readdirSync(resultsDir)
    .filter((f) => /^AUDIT-[1-9]\.json$/.test(f))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
    .map((f) => {
      const full = path.join(resultsDir, f);
      const data = readJson(full);
      return { ...data, __path: relPath(full), __sha256: sha256File(full) };
    });
}
