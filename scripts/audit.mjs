#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  ROOT,
  RESULTS_DIR,
  loadChecklists,
  loadChecklist,
  loadReleaseGates,
  getReleaseGate,
  validateChecklist,
  validateReleaseGates,
  createEmptyResult,
  detectEnvironment,
  getAppVersion,
  readJson,
  writeJson,
  nowIso,
  relPath,
  countCheckStatuses,
} from "./audits/lib.mjs";
import {
  createAuditContext,
  runAudit,
  writeAuditResult,
  certifyRelease,
  validateFile,
  renderAllProcedures,
  summarizeAuditResult,
  summarizeCertification,
} from "./audits/checks.mjs";

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (["help", "json", "reset", "skip-tests"].includes(key)) {
        flags[key] = true;
      } else {
        const value = argv[++i];
        if (value === undefined) throw new Error(`Missing value for --${key}`);
        flags[key] = value;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function resolvePath(p) {
  if (!p) return p;
  return path.isAbsolute(p) ? p : path.join(ROOT, p);
}

function printHelp() {
  console.log(`MashForge release audit CLI

Usage:
  node scripts/audit.mjs list [--json]
  node scripts/audit.mjs gates
  node scripts/audit.mjs docs
  node scripts/audit.mjs init --audit AUDIT-2 --release 1.4.0 [--out <path>]
  node scripts/audit.mjs run --audit AUDIT-2 --release 1.4.0 [--out <path>] [--result <path>] [--reset]
  node scripts/audit.mjs validate --file <path>
  node scripts/audit.mjs certify --release 1.4.0 [--results <dir>] [--out <dir>] [--accept-limitations <json-or-path>]
  node scripts/audit.mjs baseline --release 1.4.0 [--out <dir>] [--skip-tests]

Evidence flags for run/baseline:
  --real-agent-results <path>       Real agent CLI results JSON
  --installer-results <path>        Installer audit results JSON
  --game-evidence <path>            Real game launch/in-game evidence JSON
  --auth-evidence <path>            Network authentication probe evidence JSON
  --migration-evidence <path>       Previous-release data migration evidence JSON
  --two-device-results <path>       Two-device collaboration/hosting results JSON
  --second-device-results <path>    Separate physical PC Family Beta results JSON
  --load-test-results <path>        Real multi-machine load-test results JSON
  --knowledge-core-evidence <path>  Knowledge Core governance/regression evidence JSON

Exit codes:
  0  success / PASS / CONDITIONAL
  1  validation error / FAILED
  2  BLOCKED release gate
`);
}

function printList(flags) {
  const checklists = loadChecklists();
  const gates = loadReleaseGates();
  const gateValidation = validateReleaseGates(gates);
  if (flags.json) {
    console.log(JSON.stringify({ audits: checklists.map((c) => ({ auditId: c.auditId, title: c.title, mandatoryFrom: c.mandatoryFrom, checks: c.checks.length })), gates, gateValidation }, null, 2));
    return gateValidation.valid ? 0 : 1;
  }
  console.log("MashForge release audits");
  console.log("");
  console.log("Audit   Checks  Mandatory from  Title");
  console.log("------  ------  --------------  -----");
  for (const c of checklists) {
    console.log(`${c.auditId.padEnd(6)}  ${String(c.checks.length).padStart(6)}  ${c.mandatoryFrom.padEnd(14)}  ${c.title}`);
  }
  console.log("");
  console.log("Release gates");
  console.log("");
  console.log("Release  Mandatory audits");
  console.log("-------  ----------------");
  for (const [version, release] of Object.entries(gates.releases)) {
    console.log(`${version.padEnd(7)}  ${release.mandatoryAudits.join(", ")}${release.familyBeta ? " (Family Beta)" : ""}`);
  }
  console.log("");
  console.log(`Allowed release states: ${gates.allowedReleaseStates.join(", ")}`);
  if (!gateValidation.valid) {
    console.error("Gate validation errors:");
    for (const error of gateValidation.errors) console.error(`- ${error}`);
    return 1;
  }
  return 0;
}

function printGates() {
  const gates = loadReleaseGates();
  const validation = validateReleaseGates(gates);
  console.log(JSON.stringify({ ...gates, validation }, null, 2));
  return validation.valid ? 0 : 1;
}

function cmdInit(flags) {
  const auditId = flags.audit;
  const releaseVersion = flags.release;
  if (!auditId || !releaseVersion) throw new Error("init requires --audit and --release");
  const checklist = loadChecklist(auditId);
  const validation = validateChecklist(checklist);
  if (!validation.valid) throw new Error(`Invalid checklist ${auditId}: ${validation.errors.join("; ")}`);
  const outPath = resolvePath(flags.out ?? path.join("audits", "results", releaseVersion, `${auditId}.json`));
  const result = createEmptyResult({ checklist, releaseVersion, appVersion: getAppVersion(), environment: detectEnvironment() });
  writeJson(outPath, result);
  console.log(`Wrote ${relPath(outPath)} (${result.checks.length} checks, status ${result.status})`);
  return 0;
}

async function cmdRun(flags) {
  const auditId = flags.audit;
  const releaseVersion = flags.release;
  if (!auditId || !releaseVersion) throw new Error("run requires --audit and --release");
  const outPath = resolvePath(flags.out ?? path.join("audits", "results", releaseVersion, `${auditId}.json`));
  const resultPath = flags.result ? resolvePath(flags.result) : outPath;
  const existingResult = !flags.reset && fs.existsSync(resultPath) ? readJson(resultPath) : null;
  const evidenceDir = resolvePath(flags["evidence-dir"] ?? path.join("audits", "results", releaseVersion, "evidence"));
  const ctx = createAuditContext({
    releaseVersion,
    evidenceDir,
    skipTests: Boolean(flags["skip-tests"]),
    realAgentResults: flags["real-agent-results"],
    installerResults: flags["installer-results"],
    gameEvidence: flags["game-evidence"],
    authEvidence: flags["auth-evidence"],
    migrationEvidence: flags["migration-evidence"],
    twoDeviceResults: flags["two-device-results"],
    secondDeviceResults: flags["second-device-results"],
    loadTestResults: flags["load-test-results"],
    knowledgeCoreEvidence: flags["knowledge-core-evidence"],
  });
  const { result, validation } = await runAudit({ auditId, releaseVersion, existingResult, ctx });
  writeAuditResult(result, outPath);
  const summary = summarizeAuditResult(result);
  console.log(`${summary.auditId} ${summary.title}: ${summary.status}`);
  console.log(`  checks: ${summary.checks.passed} passed, ${summary.checks.failed} failed, ${summary.checks.blocked} blocked, ${summary.checks.notTested} not tested`);
  console.log(`  wrote: ${relPath(outPath)}`);
  if (!validation.valid) {
    console.error("Validation errors:");
    for (const error of validation.errors) console.error(`- ${error}`);
    return 1;
  }
  return 0;
}

function cmdValidate(flags, positional) {
  const file = flags.file ?? positional[0];
  if (!file) throw new Error("validate requires --file <path> or a positional path");
  const full = resolvePath(file);
  const result = validateFile(full);
  console.log(JSON.stringify({ file: relPath(full), ...result }, null, 2));
  return result.valid ? 0 : 1;
}

function parseAcceptedLimitations(value) {
  if (!value) return null;
  let data;
  if (value.trim().startsWith("{")) data = JSON.parse(value);
  else data = readJson(resolvePath(value));
  if (!data.acceptedBy || !data.acceptedAt || !data.reason) {
    throw new Error("accepted limitations must include acceptedBy, acceptedAt, and reason");
  }
  return data;
}

function cmdCertify(flags) {
  const releaseVersion = flags.release;
  if (!releaseVersion) throw new Error("certify requires --release");
  const resultsDir = resolvePath(flags.results ?? path.join("audits", "results", releaseVersion));
  const outDir = resolvePath(flags.out ?? path.join("audits", "results", releaseVersion));
  const acceptedLimitations = parseAcceptedLimitations(flags["accept-limitations"]);
  const { certification, validation, paths } = certifyRelease({ releaseVersion, resultsDir, outDir, acceptedLimitations });
  const summary = summarizeCertification(certification);
  console.log(`${releaseVersion} release certification: ${summary.decision}`);
  console.log(`  familyBetaReady: ${summary.familyBetaReady}`);
  console.log(`  coverage: ${summary.coverage.audits} audits, ${summary.coverage.checks} checks (${summary.coverage.passed} passed, ${summary.coverage.failed} failed, ${summary.coverage.blocked} blocked, ${summary.coverage.notTested} not tested)`);
  for (const reason of summary.decisionReasons) console.log(`  reason: ${reason}`);
  console.log(`  wrote: ${relPath(paths.certification)}`);
  console.log(`  wrote: ${relPath(paths.markdown)}`);
  console.log(`  wrote: ${relPath(paths.audit9)}`);
  if (!validation.certification.valid) {
    console.error("Certification validation errors:");
    for (const error of validation.certification.errors) console.error(`- ${error}`);
    return 1;
  }
  if (!validation.audit9.valid) {
    console.error("Audit 9 validation errors:");
    for (const error of validation.audit9.errors) console.error(`- ${error}`);
    return 1;
  }
  if (certification.decision === "FAILED") return 1;
  if (certification.decision === "BLOCKED") return 2;
  return 0;
}

async function cmdBaseline(flags) {
  const releaseVersion = flags.release;
  if (!releaseVersion) throw new Error("baseline requires --release");
  const outDir = resolvePath(flags.out ?? path.join("audits", "results", releaseVersion));
  const evidenceDir = resolvePath(flags["evidence-dir"] ?? path.join(outDir, "evidence"));
  const gate = getReleaseGate(releaseVersion);
  const ctx = createAuditContext({
    releaseVersion,
    evidenceDir,
    skipTests: Boolean(flags["skip-tests"]),
    realAgentResults: flags["real-agent-results"],
    installerResults: flags["installer-results"],
    gameEvidence: flags["game-evidence"],
    authEvidence: flags["auth-evidence"],
    migrationEvidence: flags["migration-evidence"],
    twoDeviceResults: flags["two-device-results"],
    secondDeviceResults: flags["second-device-results"],
    loadTestResults: flags["load-test-results"],
    knowledgeCoreEvidence: flags["knowledge-core-evidence"],
  });
  const auditIds = gate.mandatoryAudits.filter((id) => id !== "AUDIT-9");
  for (const auditId of auditIds) {
    const { result, validation } = await runAudit({ auditId, releaseVersion, existingResult: null, ctx });
    const outPath = path.join(outDir, `${auditId}.json`);
    writeAuditResult(result, outPath);
    const summary = summarizeAuditResult(result);
    console.log(`${summary.auditId}: ${summary.status} (${summary.checks.passed} passed, ${summary.checks.failed} failed, ${summary.checks.blocked} blocked, ${summary.checks.notTested} not tested) -> ${relPath(outPath)}`);
    if (!validation.valid) {
      console.error(`Validation errors for ${auditId}:`);
      for (const error of validation.errors) console.error(`- ${error}`);
      return 1;
    }
  }
  const { certification, validation, paths } = certifyRelease({ releaseVersion, resultsDir: outDir, outDir });
  const summary = summarizeCertification(certification);
  console.log("");
  console.log(`${releaseVersion} release certification: ${summary.decision}`);
  console.log(`  familyBetaReady: ${summary.familyBetaReady}`);
  console.log(`  coverage: ${summary.coverage.audits} audits, ${summary.coverage.checks} checks (${summary.coverage.passed} passed, ${summary.coverage.failed} failed, ${summary.coverage.blocked} blocked, ${summary.coverage.notTested} not tested)`);
  for (const reason of summary.decisionReasons) console.log(`  reason: ${reason}`);
  console.log(`  wrote: ${relPath(paths.certification)}`);
  console.log(`  wrote: ${relPath(paths.markdown)}`);
  console.log(`  wrote: ${relPath(paths.audit9)}`);
  if (!validation.certification.valid) {
    console.error("Certification validation errors:");
    for (const error of validation.certification.errors) console.error(`- ${error}`);
    return 1;
  }
  if (!validation.audit9.valid) {
    console.error("Audit 9 validation errors:");
    for (const error of validation.audit9.errors) console.error(`- ${error}`);
    return 1;
  }
  if (certification.decision === "FAILED") return 1;
  if (certification.decision === "BLOCKED") return 2;
  return 0;
}

function cmdDocs() {
  const written = renderAllProcedures();
  for (const item of written) console.log(`Wrote ${item.path} (${item.sha256.slice(0, 12)}…)`);
  return 0;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return 0;
  }
  const { flags, positional } = parseArgs(rest);
  switch (command) {
    case "list":
      return printList(flags);
    case "gates":
      return printGates();
    case "docs":
      return cmdDocs();
    case "init":
      return cmdInit(flags);
    case "run":
      return cmdRun(flags);
    case "validate":
      return cmdValidate(flags, positional);
    case "certify":
      return cmdCertify(flags);
    case "baseline":
      return cmdBaseline(flags);
    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      return 1;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error?.stack ?? error?.message ?? String(error));
    process.exitCode = 1;
  });
