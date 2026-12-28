import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  History,
  LoaderCircle,
  Play,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import type { VerificationReport, VerificationStageResult } from "../../shared/types";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { classNames, timeAgo } from "../lib/format";

function stageStatusClass(status: string): string {
  if (status === "passed") return "pill-green";
  if (status === "warning") return "pill-gold";
  if (status === "failed") return "pill-red";
  if (status === "blocked") return "pill-gold";
  if (status === "skipped") return "pill-muted";
  return "pill-muted";
}

function overallClass(status: string): string {
  if (status === "verified") return "pill-green";
  if (status === "partial") return "pill-blue";
  if (status === "failed") return "pill-red";
  if (status === "blocked") return "pill-gold";
  return "pill-muted";
}

function StageIcon({ stage }: { stage: VerificationStageResult }) {
  if (stage.status === "passed") return <CheckCircle2 size={16} />;
  if (stage.status === "failed") return <XCircle size={16} />;
  if (stage.status === "blocked" || stage.status === "warning") return <AlertTriangle size={16} />;
  return <ShieldCheck size={16} />;
}

export function VerificationPanel({ projectId, onProjectChange }: { projectId: string; onProjectChange?: () => void }) {
  const { toast } = useApp();
  const [reports, setReports] = useState<VerificationReport[]>([]);
  const [report, setReport] = useState<VerificationReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [install, setInstall] = useState(true);
  const [uninstall, setUninstall] = useState(true);
  const [launch, setLaunch] = useState(false);
  const [observeLaunch, setObserveLaunch] = useState(true);
  const [runNotes, setRunNotes] = useState("");
  const [manualStage, setManualStage] = useState<"behavior" | "launch" | "install" | "build" | "other">("behavior");
  const [manualStatus, setManualStatus] = useState<"passed" | "failed" | "blocked" | "not-tested">("passed");
  const [manualNotes, setManualNotes] = useState("");
  const [manualEvidence, setManualEvidence] = useState("");

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      const [latestRes, listRes] = await Promise.all([
        apiClient.latestVerification(projectId).catch(() => ({ report: null })),
        apiClient.projectVerifications(projectId).catch(() => ({ reports: [] })),
      ]);
      setReport(latestRes.report || null);
      setReports(listRes.reports || []);
    } catch (err) {
      toast({ kind: "error", title: "Could not load verification", text: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [projectId, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async () => {
    setBusy("run");
    try {
      const res = await apiClient.verifyProject(projectId, { install, uninstall, launch, observeLaunch: launch && observeLaunch, notes: runNotes.trim() || undefined });
      setReport(res.report);
      setRunNotes("");
      const listRes = await apiClient.projectVerifications(projectId).catch(() => ({ reports: [] }));
      setReports(listRes.reports || []);
      onProjectChange?.();
      toast({
        kind: res.report.status === "failed" ? "error" : res.report.status === "verified" ? "success" : "info",
        title: `Verification ${res.report.status}`,
        text: res.report.summary,
      });
    } catch (err) {
      toast({ kind: "error", title: "Verification failed to run", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const submitManual = async () => {
    if (!manualNotes.trim()) {
      toast({ kind: "warn", title: "Describe what you observed" });
      return;
    }
    if (manualStatus === "passed" && !manualEvidence.trim()) {
      toast({ kind: "warn", title: "Evidence is required for a passed manual verification", text: "Add a screenshot filename, log line, or observation record." });
      return;
    }
    setBusy("manual");
    try {
      const res = await apiClient.manualVerification(projectId, {
        stage: manualStage,
        status: manualStatus,
        notes: manualNotes.trim(),
        evidence: manualEvidence.trim() || undefined,
      });
      setReport(res.report);
      setManualNotes("");
      setManualEvidence("");
      const listRes = await apiClient.projectVerifications(projectId).catch(() => ({ reports: [] }));
      setReports(listRes.reports || []);
      onProjectChange?.();
      toast({ kind: "success", title: "Manual verification recorded", text: res.report.summary });
    } catch (err) {
      toast({ kind: "error", title: "Could not record manual verification", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  if (loading && !report) {
    return (
      <section className="panel v13-section">
        <div className="muted"><LoaderCircle size={16} className="spin" /> Loading verification…</div>
      </section>
    );
  }

  return (
    <div className="v13-verify-layout">
      <div className="v13-stack">
        <section className="panel v13-section">
          <div className="panel-head">
            <h2 className="panel-title">
              <ShieldCheck size={18} /> Verification workflow
            </h2>
            <button className="btn btn-secondary btn-sm" onClick={() => void load()} disabled={busy !== null}>
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
          <p className="hint" style={{ marginBottom: 10 }}>
            MashForge separates what it can prove automatically from what only you can observe in the game. Build, installation, launch, and in-game behavior
            are reported separately — installing files never counts as proving the mod works.
          </p>
          <div className="v13-verify-options">
            <label className="checkbox-row">
              <input type="checkbox" checked={install} onChange={(e) => setInstall(e.target.checked)} />
              <span>Install into game folder and verify installed files by SHA-256</span>
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={uninstall} onChange={(e) => setUninstall(e.target.checked)} />
              <span>Uninstall and verify backups/restore after install</span>
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={launch} onChange={(e) => setLaunch(e.target.checked)} />
              <span>Request game launch (only proves the launcher started, not in-game behavior)</span>
            </label>
            {launch && (
              <label className="checkbox-row">
                <input type="checkbox" checked={observeLaunch} onChange={(e) => setObserveLaunch(e.target.checked)} />
                <span>Observe the game process/window after launch and record the observation</span>
              </label>
            )}
          </div>
          <label className="field">
            <span>Run notes (optional)</span>
            <input value={runNotes} onChange={(e) => setRunNotes(e.target.value)} placeholder="What are you checking in this run?" />
          </label>
          <div className="v12-section-actions">
            <button className="btn btn-primary" onClick={() => void run()} disabled={busy !== null}>
              {busy === "run" ? <span className="btn-spinner" /> : <Play size={15} />} Run verification
            </button>
          </div>
        </section>

        {report ? (
          <section className="panel v13-section">
            <div className="panel-head">
              <h2 className="panel-title">
                <ClipboardCheck size={18} /> Latest report
                <span className={classNames("pill", overallClass(report.status))}>{report.status}</span>
              </h2>
              <span className="muted small">{timeAgo(report.createdAt)} · {report.requestedBy || "MashForge"}</span>
            </div>
            <div className="v13-note" style={{ marginBottom: 10 }}>
              <ShieldCheck size={15} />
              <div>{report.summary}</div>
            </div>
            <div className="v13-verify-flags">
              <span className={classNames("pill", report.buildVerified ? "pill-green" : "pill-muted")}>Build {report.buildVerified ? "verified" : "not verified"}</span>
              <span className={classNames("pill", report.installationVerified ? "pill-green" : "pill-muted")}>Installation {report.installationVerified ? "verified" : "not verified"}</span>
              <span className={classNames("pill", report.launchVerified ? "pill-green" : "pill-muted")}>Launch {report.launchVerified ? "verified" : "not tested"}</span>
              <span className={classNames("pill", report.inGameVerified ? "pill-green" : "pill-gold")}>In-game behavior {report.inGameVerified ? "verified" : "not tested"}</span>
            </div>
            <div className="v13-stage-list">
              {report.stages.map((stage) => (
                <div className={classNames("v13-stage-card", `stage-${stage.status}`)} key={stage.id}>
                  <div className="v13-stage-head">
                    <span className={classNames("v13-stage-icon", stageStatusClass(stage.status))}>
                      <StageIcon stage={stage} />
                    </span>
                    <div className="grow">
                      <div className="v13-stage-title">
                        {stage.label}
                        <span className={classNames("pill", stageStatusClass(stage.status))}>{stage.status}</span>
                        {!stage.automated && <span className="pill pill-gold">manual</span>}
                      </div>
                      <div className="muted small">{stage.summary}</div>
                    </div>
                  </div>
                  {stage.details.length > 0 && (
                    <details className="v13-details">
                      <summary>Details ({stage.details.length})</summary>
                      <div className="v13-stage-details">
                        {stage.details.map((line, index) => (
                          <div key={index} className="muted small">{line}</div>
                        ))}
                      </div>
                    </details>
                  )}
                  {stage.evidence && <div className="v13-evidence">Evidence: {stage.evidence}</div>}
                </div>
              ))}
            </div>
            {report.notes.length > 0 && (
              <div className="v13-report-notes">
                {report.notes.map((note, index) => <div className="muted small" key={index}>· {note}</div>)}
              </div>
            )}
          </section>
        ) : (
          <section className="panel v13-section">
            <div className="v13-empty">
              <ShieldCheck size={34} />
              <h3>No verification report yet</h3>
              <p className="muted">Run verification to check structure, dependencies, build, integrity, installation, backup preservation, launch, and uninstall.</p>
            </div>
          </section>
        )}
      </div>

      <div className="v13-stack">
        <section className="panel v13-section">
          <div className="panel-head">
            <h2 className="panel-title">
              <ClipboardCheck size={18} /> Record manual verification
            </h2>
          </div>
          <p className="hint" style={{ marginBottom: 10 }}>
            Use this after you actually launch the game or test the mod in-game. Your notes become evidence in a new derived report; automated stages are carried
            forward.
          </p>
          <div className="form-grid two-col">
            <label className="field">
              <span>Stage</span>
              <select value={manualStage} onChange={(e) => setManualStage(e.target.value as typeof manualStage)}>
                <option value="behavior">In-game behavior</option>
                <option value="launch">Game launch</option>
                <option value="install">Installation</option>
                <option value="build">Build</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label className="field">
              <span>Result</span>
              <select value={manualStatus} onChange={(e) => setManualStatus(e.target.value as typeof manualStatus)}>
                <option value="passed">Passed</option>
                <option value="failed">Failed</option>
                <option value="blocked">Blocked</option>
                <option value="not-tested">Not tested</option>
              </select>
            </label>
          </div>
          <label className="field">
            <span>What did you observe?</span>
            <textarea
              rows={3}
              value={manualNotes}
              onChange={(e) => setManualNotes(e.target.value)}
              placeholder="Example: Enabled the pack in Minecraft, opened a new world, and saw the renamed diamond item in the creative inventory."
            />
          </label>
          <label className="field">
            <span>Evidence (optional)</span>
            <input value={manualEvidence} onChange={(e) => setManualEvidence(e.target.value)} placeholder="Required for passed: screenshot filename, log line, observation record…" />
          </label>
          <div className="v12-section-actions">
            <button className="btn btn-primary" onClick={() => void submitManual()} disabled={busy !== null || !manualNotes.trim()}>
              {busy === "manual" ? <span className="btn-spinner" /> : <ClipboardCheck size={15} />} Save manual verification
            </button>
          </div>
        </section>

        <section className="panel v13-section">
          <div className="panel-head">
            <h2 className="panel-title">
              <History size={18} /> Report history <span className="pill pill-muted">{reports.length}</span>
            </h2>
          </div>
          {reports.length === 0 ? (
            <div className="muted">No verification reports yet.</div>
          ) : (
            <div className="v12-list">
              {reports.map((item) => (
                <button
                  key={item.id}
                  className={classNames("v13-report-row", report?.id === item.id && "active")}
                  onClick={() => setReport(item)}
                >
                  <div className="v12-row-main">
                    <div className="v12-row-title">
                      <span className={classNames("pill", overallClass(item.status))}>{item.status}</span>
                      <span className="muted small">{timeAgo(item.createdAt)}</span>
                    </div>
                    <div className="muted small">{item.summary}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
