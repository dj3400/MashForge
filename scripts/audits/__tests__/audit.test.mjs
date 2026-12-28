import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  ROOT,
  CHECKLISTS_DIR,
  SCHEMAS_DIR,
  loadChecklists,
  loadChecklist,
  loadReleaseGates,
  validateChecklist,
  validateReleaseGates,
  createEmptyResult,
  makeEvidence,
  computeAuditStatus,
  computeVerificationFlags,
  validateAuditResult,
  validateCertification,
  computeCertificationDecision,
  buildAudit9Result,
  finalizeCertification,
  renderCertificationMarkdown,
  renderProcedureMarkdown,
  scanReleaseArtifacts,
  parseTestResults,
  findTestResults,
  nowIso,
  getAppVersion,
} from "../lib.mjs";

const environment = {
  hostname: "test-host",
  platform: "win32",
  osRelease: "10.0.26100",
  arch: "x64",
  nodeVersion: "v24.0.0",
  appVersion: getAppVersion(),
  electronVersion: "45.8.2",
  timestamp: nowIso(),
  cwd: ROOT,
  machineType: "local",
};

const checklists = new Map(loadChecklists().map((c) => [c.auditId, c]));

function makePassingResult(auditId, releaseVersion = "1.4.0") {
  const checklist = loadChecklist(auditId);
  const result = createEmptyResult({ checklist, releaseVersion, appVersion: getAppVersion(), environment });
  result.checks = checklist.checks.map((spec) => ({
    id: spec.id,
    title: spec.title,
    mandatory: spec.mandatory !== false,
    automation: spec.automation,
    status: "passed",
    summary: "Synthetic passing check for framework tests.",
    details: [],
    evidence: spec.requiresEvidence.map((type) => makeEvidence({ type, description: `Synthetic ${type} evidence for ${spec.id}` })),
    reproductionSteps: [],
    severity: null,
    realDevice: auditId === "AUDIT-1" && spec.id === "1.1",
    simulated: auditId === "AUDIT-3",
    metrics: {},
    updatedAt: nowIso(),
  }));
  result.status = computeAuditStatus(result.checks);
  if (checklist.verificationFlags) result.verificationFlags = computeVerificationFlags(checklist, result.checks);
  if (auditId === "AUDIT-3") {
    result.testClassification = {
      realAgent: [
        { agent: "codex", version: "1.0.0", ok: true },
        { agent: "opencode", version: "1.0.0", ok: true },
        { agent: "aider", version: "1.0.0", ok: true },
      ],
      simulated: [{ name: "server/__tests__/v13.test.ts", type: "simulated" }],
    };
  }
  result.knownLimitations = [];
  result.outstandingRisks = [];
  result.failures = [];
  return result;
}

function makeFailedResult(auditId, checkId, severity = "high") {
  const result = makePassingResult(auditId);
  const check = result.checks.find((c) => c.id === checkId);
  check.status = "failed";
  check.summary = "Synthetic failure.";
  check.severity = severity;
  check.reproductionSteps = ["Run the failing scenario", "Inspect the log"];
  result.failures = [
    {
      checkId,
      severity,
      summary: check.summary,
      reproductionSteps: check.reproductionSteps,
      resolved: false,
    },
  ];
  result.status = computeAuditStatus(result.checks);
  if (checklists.get(auditId).verificationFlags) {
    result.verificationFlags = computeVerificationFlags(checklists.get(auditId), result.checks);
  }
  return result;
}

function artifacts(exists = true) {
  return [
    { name: "MashForge-Setup-1.4.0.exe", path: "release/MashForge-Setup-1.4.0.exe", exists, sizeBytes: exists ? 100 : null, sha256: exists ? "A".repeat(64) : null },
    { name: "MashForge-Portable-1.4.0.exe", path: "release/MashForge-Portable-1.4.0.exe", exists, sizeBytes: exists ? 90 : null, sha256: exists ? "B".repeat(64) : null },
    { name: "MashForge.exe", path: "release/win-unpacked/MashForge.exe", exists, sizeBytes: exists ? 80 : null, sha256: exists ? "C".repeat(64) : null },
  ];
}

test("all nine checklists and the release gate table are valid", () => {
  const all = loadChecklists();
  assert.equal(all.length, 9);
  for (const checklist of all) {
    const validation = validateChecklist(checklist);
    assert.equal(validation.valid, true, `${checklist.auditId}: ${validation.errors.join("; ")}`);
    assert.ok(checklist.checks.length > 0);
    for (const check of checklist.checks) {
      assert.equal(check.mandatory, true, `${checklist.auditId}/${check.id} must be mandatory`);
      assert.ok(check.procedure.length > 20, `${checklist.auditId}/${check.id} needs a procedure`);
      assert.ok(check.passCriteria.length > 10, `${checklist.auditId}/${check.id} needs pass criteria`);
      assert.ok(Array.isArray(check.requiresEvidence) && check.requiresEvidence.length > 0);
    }
  }
  const gates = loadReleaseGates();
  const gateValidation = validateReleaseGates(gates);
  assert.equal(gateValidation.valid, true, gateValidation.errors.join("; "));
  assert.deepEqual(gates.releases["1.4.0"].mandatoryAudits, ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8", "AUDIT-9"]);
  assert.deepEqual(gates.releases["1.5.0"].mandatoryAudits, ["AUDIT-2", "AUDIT-4", "AUDIT-5", "AUDIT-6", "AUDIT-8", "AUDIT-9"]);
  assert.deepEqual(gates.releases["1.6.0"].mandatoryAudits, ["AUDIT-6", "AUDIT-7", "AUDIT-8", "AUDIT-9"]);
  assert.deepEqual(gates.releases["1.7.0"].mandatoryAudits, ["AUDIT-4", "AUDIT-5", "AUDIT-6", "AUDIT-7", "AUDIT-8", "AUDIT-9"]);
  assert.equal(gates.releases["1.8.0"].mandatoryAudits.length, 9);
  assert.equal(gates.releases["1.8.0"].familyBeta, true);
});

test("audit-specific rules are encoded in the checklists", () => {
  const audit2 = checklists.get("AUDIT-2");
  assert.deepEqual(Object.keys(audit2.verificationFlags).sort(), ["buildVerified", "inGameVerified", "installationVerified", "launchVerified"]);
  assert.deepEqual(audit2.verificationFlags.launchVerified, ["2.8"]);
  assert.deepEqual(audit2.verificationFlags.inGameVerified, ["2.9"]);
  const audit3 = checklists.get("AUDIT-3");
  assert.ok(audit3.testClassification.rule.includes("separately"));
  const audit5 = checklists.get("AUDIT-5");
  assert.ok(audit5.releaseRule.includes("256-player claim requires documented sustained-load testing"));
  assert.ok(audit5.checks.some((c) => c.id === "5.14" && c.title.includes("256-player")));
  const audit6 = checklists.get("AUDIT-6");
  const audit7 = checklists.get("AUDIT-7");
  assert.equal(audit6.implementationStatus, "not-implemented");
  assert.equal(audit7.implementationStatus, "not-implemented");
  assert.equal(audit6.checks.length, 17);
  assert.equal(audit7.checks.length, 15);
  const audit8 = checklists.get("AUDIT-8");
  assert.ok(audit8.checks.some((c) => c.id === "8.7" && c.title === "Network authentication"));
  assert.ok(audit8.checks.some((c) => c.id === "8.16" && c.title.includes("No imported code executes automatically")));
  const audit9 = checklists.get("AUDIT-9");
  assert.equal(audit9.checks.length, 13);
  assert.ok(audit9.checks.some((c) => c.id === "9.13" && c.title.includes("Never convert")));
});

test("JSON schema files exist and parse", () => {
  for (const name of ["checklist.schema.json", "audit-result.schema.json", "release-certification.schema.json", "release-gates.schema.json"]) {
    const file = path.join(SCHEMAS_DIR, name);
    assert.equal(fs.existsSync(file), true, `${name} missing`);
    const schema = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.ok(schema.title);
  }
});

test("computeAuditStatus respects failed > blocked > not-tested > passed", () => {
  const check = (status, mandatory = true) => ({ status, mandatory });
  assert.equal(computeAuditStatus([check("passed"), check("passed")]), "passed");
  assert.equal(computeAuditStatus([check("passed"), check("blocked")]), "blocked");
  assert.equal(computeAuditStatus([check("passed"), check("not-tested")]), "not-tested");
  assert.equal(computeAuditStatus([check("blocked"), check("not-tested")]), "blocked");
  assert.equal(computeAuditStatus([check("failed"), check("blocked")]), "failed");
  assert.equal(computeAuditStatus([check("failed", false), check("passed")]), "passed");
  assert.equal(computeAuditStatus([]), "not-tested");
});

test("createEmptyResult never marks checks as passed", () => {
  const result = createEmptyResult({ checklist: checklists.get("AUDIT-2"), releaseVersion: "1.4.0", appVersion: getAppVersion(), environment });
  assert.equal(result.status, "not-tested");
  assert.ok(result.checks.every((c) => c.status === "not-tested"));
  assert.deepEqual(result.verificationFlags, { buildVerified: false, installationVerified: false, launchVerified: false, inGameVerified: false });
  const audit3 = createEmptyResult({ checklist: checklists.get("AUDIT-3"), releaseVersion: "1.4.0", appVersion: getAppVersion(), environment });
  assert.deepEqual(audit3.testClassification, { realAgent: [], simulated: [] });
});

test("validateAuditResult accepts a complete passing result and rejects missing evidence/checks", () => {
  const checklist = checklists.get("AUDIT-2");
  const result = makePassingResult("AUDIT-2");
  assert.equal(validateAuditResult(result, checklist).valid, true);

  const noEvidence = structuredClone(result);
  noEvidence.checks[0].evidence = [];
  assert.equal(validateAuditResult(noEvidence, checklist).valid, false);

  const missingCheck = structuredClone(result);
  missingCheck.checks = missingCheck.checks.filter((c) => c.id !== "2.10");
  assert.equal(validateAuditResult(missingCheck, checklist).valid, false);

  const wrongStatus = structuredClone(result);
  wrongStatus.status = "blocked";
  assert.equal(validateAuditResult(wrongStatus, checklist).valid, false);
});

test("Audit 2 verification flags cannot be inferred from other checks", () => {
  const checklist = checklists.get("AUDIT-2");
  const result = makePassingResult("AUDIT-2");
  const launch = result.checks.find((c) => c.id === "2.8");
  launch.status = "blocked";
  launch.summary = "Real game launch not performed.";
  launch.evidence = [];
  result.status = computeAuditStatus(result.checks);
  result.verificationFlags = computeVerificationFlags(checklist, result.checks);
  assert.equal(result.verificationFlags.buildVerified, true);
  assert.equal(result.verificationFlags.installationVerified, true);
  assert.equal(result.verificationFlags.launchVerified, false);
  assert.equal(result.verificationFlags.inGameVerified, true);
  assert.equal(validateAuditResult(result, checklist).valid, true);

  const inferred = structuredClone(result);
  inferred.verificationFlags.launchVerified = true;
  assert.equal(validateAuditResult(inferred, checklist).valid, false);

  const inGameBlocked = structuredClone(result);
  const inGame = inGameBlocked.checks.find((c) => c.id === "2.9");
  inGame.status = "blocked";
  inGame.summary = "In-game behavior not observed.";
  inGame.evidence = [];
  inGameBlocked.status = computeAuditStatus(inGameBlocked.checks);
  inGameBlocked.verificationFlags = computeVerificationFlags(checklist, inGameBlocked.checks);
  assert.equal(inGameBlocked.verificationFlags.launchVerified, false);
  assert.equal(inGameBlocked.verificationFlags.inGameVerified, false);
  assert.equal(validateAuditResult(inGameBlocked, checklist).valid, true);
});

test("Audit 1 check 1.1 requires realDevice=true when passed", () => {
  const checklist = checklists.get("AUDIT-1");
  const result = makePassingResult("AUDIT-1");
  assert.equal(validateAuditResult(result, checklist).valid, true);
  const fake = structuredClone(result);
  fake.checks.find((c) => c.id === "1.1").realDevice = false;
  assert.equal(validateAuditResult(fake, checklist).valid, false);
});

test("Audit 3 requires separate real-agent and simulated test reporting", () => {
  const checklist = checklists.get("AUDIT-3");
  const result = makePassingResult("AUDIT-3");
  assert.equal(validateAuditResult(result, checklist).valid, true);
  const noReal = structuredClone(result);
  noReal.testClassification.realAgent = [];
  assert.equal(validateAuditResult(noReal, checklist).valid, false);
  const noSimulated = structuredClone(result);
  noSimulated.testClassification.simulated = [];
  assert.equal(validateAuditResult(noSimulated, checklist).valid, false);
});

test("failed checks require severity, reproduction steps, and a matching failure entry", () => {
  const checklist = checklists.get("AUDIT-2");
  const result = makeFailedResult("AUDIT-2", "2.1", "high");
  assert.equal(validateAuditResult(result, checklist).valid, true);
  const noSteps = structuredClone(result);
  noSteps.checks.find((c) => c.id === "2.1").reproductionSteps = [];
  assert.equal(validateAuditResult(noSteps, checklist).valid, false);
  const noFailure = structuredClone(result);
  noFailure.failures = [];
  assert.equal(validateAuditResult(noFailure, checklist).valid, false);
});

test("computeCertificationDecision: all passing audits produce PASS", () => {
  const gate = { ...loadReleaseGates().releases["1.4.0"], releaseVersion: "1.4.0", auditVersion: "1.0.0", audits: loadReleaseGates().audits };
  const results = ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8"].map((id) => makePassingResult(id));
  const draft = computeCertificationDecision({
    releaseVersion: "1.4.0",
    gate,
    auditResults: results,
    artifacts: artifacts(true),
    codeSigning: { status: "signed", details: "Valid" },
    environment,
    checklists,
    generatedAt: "2026-12-26T00:00:00.000Z",
  });
  assert.equal(draft.decision, "PASS");
  assert.equal(draft.coverage.failed, 0);
  assert.equal(draft.coverage.blocked, 0);
  assert.equal(draft.coverage.notTested, 0);
});

test("computeCertificationDecision: missing, blocked, not-tested, and noncritical failures are BLOCKED", () => {
  const gate = { ...loadReleaseGates().releases["1.4.0"], releaseVersion: "1.4.0", auditVersion: "1.0.0", audits: loadReleaseGates().audits };
  const base = ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8"].map((id) => makePassingResult(id));
  const opts = { releaseVersion: "1.4.0", gate, artifacts: artifacts(true), codeSigning: { status: "signed", details: "Valid" }, environment, checklists };

  const missing = computeCertificationDecision({ ...opts, auditResults: base.filter((r) => r.auditId !== "AUDIT-8") });
  assert.equal(missing.decision, "BLOCKED");
  assert.ok(missing.decisionReasons.some((r) => r.includes("Missing mandatory audit")));

  const blocked = structuredClone(base);
  const blockedCheck = blocked[0].checks.find((c) => c.id === "1.1");
  blockedCheck.status = "blocked";
  blockedCheck.summary = "No second PC.";
  blockedCheck.evidence = [];
  blocked[0].status = computeAuditStatus(blocked[0].checks);
  const blockedDecision = computeCertificationDecision({ ...opts, auditResults: blocked });
  assert.equal(blockedDecision.decision, "BLOCKED");

  const notTested = structuredClone(base);
  const nt = notTested[1].checks.find((c) => c.id === "2.8");
  nt.status = "not-tested";
  nt.summary = "Not run.";
  nt.evidence = [];
  notTested[1].status = computeAuditStatus(notTested[1].checks);
  notTested[1].verificationFlags = computeVerificationFlags(checklists.get("AUDIT-2"), notTested[1].checks);
  const ntDecision = computeCertificationDecision({ ...opts, auditResults: notTested });
  assert.equal(ntDecision.decision, "BLOCKED");

  const nonCritical = base.map((r) => (r.auditId === "AUDIT-2" ? makeFailedResult("AUDIT-2", "2.1", "high") : r));
  const ncDecision = computeCertificationDecision({ ...opts, auditResults: nonCritical });
  assert.equal(ncDecision.decision, "BLOCKED");
});

test("computeCertificationDecision: critical failure produces FAILED", () => {
  const gate = { ...loadReleaseGates().releases["1.4.0"], releaseVersion: "1.4.0", auditVersion: "1.0.0", audits: loadReleaseGates().audits };
  const results = ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8"].map((id) => (id === "AUDIT-8" ? makeFailedResult("AUDIT-8", "8.13", "critical") : makePassingResult(id)));
  const draft = computeCertificationDecision({
    releaseVersion: "1.4.0",
    gate,
    auditResults: results,
    artifacts: artifacts(true),
    codeSigning: { status: "signed", details: "Valid" },
    environment,
    checklists,
  });
  assert.equal(draft.decision, "FAILED");
  assert.ok(draft.failedChecks.some((c) => c.severity === "critical"));
});

test("computeCertificationDecision: limitations require explicit acceptance for CONDITIONAL", () => {
  const gate = { ...loadReleaseGates().releases["1.4.0"], releaseVersion: "1.4.0", auditVersion: "1.0.0", audits: loadReleaseGates().audits };
  const results = ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8"].map((id) => makePassingResult(id));
  results[0].knownLimitations = ["Noncritical limitation."];
  const opts = { releaseVersion: "1.4.0", gate, auditResults: results, artifacts: artifacts(true), codeSigning: { status: "signed", details: "Valid" }, environment, checklists };
  const unaccepted = computeCertificationDecision(opts);
  assert.equal(unaccepted.decision, "BLOCKED");
  const accepted = computeCertificationDecision({
    ...opts,
    acceptedLimitations: { acceptedBy: "Release owner", acceptedAt: nowIso(), reason: "Accepted for release." },
  });
  assert.equal(accepted.decision, "CONDITIONAL");
});

test("Family Beta requires Audit 1 real-device evidence and all required audits", () => {
  const gates = loadReleaseGates();
  const gate = { ...gates.releases["1.8.0"], releaseVersion: "1.8.0", auditVersion: "1.0.0", audits: gates.audits };
  const all = ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-4", "AUDIT-5", "AUDIT-6", "AUDIT-7", "AUDIT-8"].map((id) => makePassingResult(id, "1.8.0"));
  const ready = computeCertificationDecision({
    releaseVersion: "1.8.0",
    gate,
    auditResults: all,
    artifacts: artifacts(true),
    codeSigning: { status: "signed", details: "Valid" },
    environment,
    checklists,
  });
  assert.equal(ready.decision, "PASS");
  assert.equal(ready.familyBetaReady, true);

  const noRealDevice = structuredClone(all);
  const check11 = noRealDevice[0].checks.find((c) => c.id === "1.1");
  check11.status = "blocked";
  check11.summary = "No separate physical PC.";
  check11.evidence = [];
  check11.realDevice = false;
  noRealDevice[0].status = computeAuditStatus(noRealDevice[0].checks);
  const notReady = computeCertificationDecision({
    releaseVersion: "1.8.0",
    gate,
    auditResults: noRealDevice,
    artifacts: artifacts(true),
    codeSigning: { status: "signed", details: "Valid" },
    environment,
    checklists,
  });
  assert.equal(notReady.decision, "BLOCKED");
  assert.equal(notReady.familyBetaReady, false);
  assert.ok(notReady.familyBetaReasons.some((r) => r.includes("1.1")));
});

test("Audit 9 generation and finalization keep missing artifacts BLOCKED", () => {
  const gates = loadReleaseGates();
  const gate = { ...gates.releases["1.4.0"], releaseVersion: "1.4.0", auditVersion: "1.0.0", audits: gates.audits };
  const results = ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8"].map((id) => makePassingResult(id));
  const draft = computeCertificationDecision({
    releaseVersion: "1.4.0",
    gate,
    auditResults: results,
    artifacts: artifacts(false),
    codeSigning: { status: "unknown", details: "Not built" },
    environment,
    checklists,
  });
  assert.equal(draft.decision, "PASS");
  const audit9 = buildAudit9Result({ certification: draft, gate, checklist: checklists.get("AUDIT-9"), environment });
  assert.equal(audit9.status, "blocked");
  assert.equal(audit9.checks.find((c) => c.id === "9.10").status, "blocked");
  const cert = finalizeCertification({ draft, gate, audit9Result: audit9 });
  assert.equal(cert.decision, "BLOCKED");
  assert.equal(cert.coverage.audits, 5);
  assert.equal(validateCertification(cert, gate).valid, true);
});

test("Audit 9 passes when all artifacts exist and the draft is PASS", () => {
  const gates = loadReleaseGates();
  const gate = { ...gates.releases["1.4.0"], releaseVersion: "1.4.0", auditVersion: "1.0.0", audits: gates.audits };
  const results = ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8"].map((id) => makePassingResult(id));
  const draft = computeCertificationDecision({
    releaseVersion: "1.4.0",
    gate,
    auditResults: results,
    artifacts: artifacts(true),
    codeSigning: { status: "signed", details: "Valid" },
    environment,
    checklists,
  });
  const audit9 = buildAudit9Result({ certification: draft, gate, checklist: checklists.get("AUDIT-9"), environment });
  assert.equal(audit9.status, "passed");
  const cert = finalizeCertification({ draft, gate, audit9Result: audit9 });
  assert.equal(cert.decision, "PASS");
  assert.equal(validateCertification(cert, gate).valid, true);
});

test("validateCertification rejects invalid release states and inconsistent decisions", () => {
  const gates = loadReleaseGates();
  const gate = { ...gates.releases["1.4.0"], releaseVersion: "1.4.0", auditVersion: "1.0.0", audits: gates.audits };
  const results = ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8"].map((id) => makePassingResult(id));
  const draft = computeCertificationDecision({
    releaseVersion: "1.4.0",
    gate,
    auditResults: results,
    artifacts: artifacts(true),
    codeSigning: { status: "signed", details: "Valid" },
    environment,
    checklists,
  });
  const audit9 = buildAudit9Result({ certification: draft, gate, checklist: checklists.get("AUDIT-9"), environment });
  const cert = finalizeCertification({ draft, gate, audit9Result: audit9 });
  assert.equal(validateCertification(cert, gate).valid, true);

  const badState = structuredClone(cert);
  badState.decision = "READY";
  assert.equal(validateCertification(badState, gate).valid, false);

  const blockedPass = structuredClone(cert);
  blockedPass.decision = "PASS";
  blockedPass.blockedChecks = [{ auditId: "AUDIT-1", id: "1.1", title: "x", status: "blocked", summary: "x", severity: null }];
  blockedPass.coverage.blocked = 1;
  blockedPass.coverage.checks += 1;
  assert.equal(validateCertification(blockedPass, gate).valid, false);

  const conditionalNoAccept = structuredClone(cert);
  conditionalNoAccept.decision = "CONDITIONAL";
  conditionalNoAccept.knownLimitations = ["limitation"];
  conditionalNoAccept.acceptedLimitations = null;
  assert.equal(validateCertification(conditionalNoAccept, gate).valid, false);
});

test("renderCertificationMarkdown includes all required report sections", () => {
  const gates = loadReleaseGates();
  const gate = { ...gates.releases["1.4.0"], releaseVersion: "1.4.0", auditVersion: "1.0.0", audits: gates.audits };
  const results = ["AUDIT-1", "AUDIT-2", "AUDIT-3", "AUDIT-8"].map((id) => makePassingResult(id));
  const draft = computeCertificationDecision({
    releaseVersion: "1.4.0",
    gate,
    auditResults: results,
    artifacts: artifacts(true),
    codeSigning: { status: "signed", details: "Valid" },
    environment,
    checklists,
  });
  const audit9 = buildAudit9Result({ certification: draft, gate, checklist: checklists.get("AUDIT-9"), environment });
  const cert = finalizeCertification({ draft, gate, audit9Result: audit9 });
  const md = renderCertificationMarkdown(cert);
  for (const heading of [
    "Decision:",
    "Decision reasons",
    "Test environment",
    "Mandatory audits",
    "Coverage",
    "Passed checks",
    "Failed checks",
    "Blocked checks",
    "Not-tested checks",
    "Known limitations",
    "Outstanding risks",
    "Release artifact hashes",
    "Code signing",
  ]) {
    assert.ok(md.includes(heading), `missing markdown section: ${heading}`);
  }
});

test("renderProcedureMarkdown includes every check and its pass criteria", () => {
  const checklist = checklists.get("AUDIT-8");
  const md = renderProcedureMarkdown(checklist);
  assert.ok(md.includes("# AUDIT-8 — Security, Recovery and Release Integrity"));
  for (const check of checklist.checks) {
    assert.ok(md.includes(`### ${check.id} — ${check.title}`), `missing check ${check.id}`);
    assert.ok(md.includes(check.passCriteria));
  }
});

test("parseTestResults parses Node test reporter lines and strips durations", () => {
  const parsed = parseTestResults("✔ first test (12ms)\n✖ second test (3.5ms)\nnot a test\n");
  assert.deepEqual(parsed, [
    { name: "first test", passed: true },
    { name: "second test", passed: false },
  ]);
  const found = findTestResults(parsed, ["first test", "missing test"]);
  assert.equal(found.ok, false);
  assert.equal(found.missing.length, 1);
  assert.equal(found.matched.length, 1);
});

test("scanReleaseArtifacts reports missing artifacts without inventing hashes", () => {
  const info = scanReleaseArtifacts("9.9.9");
  assert.equal(info.artifacts.length, 3);
  assert.ok(info.artifacts.every((a) => a.exists === false && a.sha256 === null));
  assert.equal(info.codeSigning.status, "unknown");
});

test("validateReleaseGates rejects a wrong gate table", () => {
  const gates = structuredClone(loadReleaseGates());
  gates.releases["1.4.0"].mandatoryAudits = ["AUDIT-1", "AUDIT-2"];
  const validation = validateReleaseGates(gates);
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some((e) => e.includes("1.4.0")));
});
