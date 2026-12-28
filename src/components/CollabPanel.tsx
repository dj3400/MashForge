import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  FilePlus2,
  History,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  XCircle,
} from "lucide-react";
import type { CollabProposal, CollabRole, CollabSession, CollabSyncState, ModProject } from "../../shared/types";
import { ApiError, apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { classNames, timeAgo } from "../lib/format";

interface CollabPanelProps {
  project: ModProject;
  onProjectChange: () => void | Promise<void>;
}

function proposalClass(status: string): string {
  if (status === "approved" || status === "applied") return "pill-green";
  if (status === "rejected") return "pill-red";
  if (status === "withdrawn") return "pill-muted";
  return "pill-gold";
}

export function CollabPanel({ project, onProjectChange }: CollabPanelProps) {
  const { profile, toast } = useApp();
  const [session, setSession] = useState<CollabSession | null>(null);
  const [sync, setSync] = useState<CollabSyncState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sessionTitle, setSessionTitle] = useState("");
  const [inviteHandle, setInviteHandle] = useState("");
  const [inviteRole, setInviteRole] = useState<CollabRole>("editor");
  const [proposalTitle, setProposalTitle] = useState("");
  const [proposalDescription, setProposalDescription] = useState("");
  const [proposalFiles, setProposalFiles] = useState<{ path: string; content: string; delete: boolean }[]>([{ path: "", content: "", delete: false }]);

  const loadSession = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.collabSession(project.id);
      setSession(res.session);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setSession(null);
      } else if (err instanceof ApiError && err.status === 403) {
        setSession(null);
        setError("You are not a member of this project's collaboration session.");
      } else {
        setError(err instanceof Error ? err.message : "Could not load collaboration session");
      }
    } finally {
      setLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const myRole = useMemo(() => session?.members.find((member) => member.profileId === profile?.id)?.role || null, [profile?.id, session]);
  const canPropose = myRole === "owner" || myRole === "editor";
  const canReview = myRole === "owner" || myRole === "reviewer";
  const canApply = myRole === "owner" || myRole === "editor";
  const isOwner = myRole === "owner";

  const createSession = async () => {
    setBusy("create-session");
    try {
      const res = await apiClient.ensureCollabSession(project.id, sessionTitle.trim() || undefined);
      setSession(res.session);
      setSessionTitle("");
      toast({ kind: "success", title: "Collaboration session created", text: "Invite editors, reviewers, or viewers by handle." });
    } catch (err) {
      toast({ kind: "error", title: "Could not create session", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const invite = async () => {
    if (!inviteHandle.trim()) {
      toast({ kind: "warn", title: "Enter a profile handle to invite" });
      return;
    }
    setBusy("invite");
    try {
      const res = await apiClient.inviteCollabMember(project.id, { handle: inviteHandle.trim(), role: inviteRole });
      setSession(res.session);
      setInviteHandle("");
      toast({ kind: "success", title: "Member invited", text: `@${inviteHandle.trim()} · ${inviteRole}` });
    } catch (err) {
      toast({ kind: "error", title: "Could not invite member", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const updateRole = async (memberId: string, role: CollabRole) => {
    setBusy(`role-${memberId}`);
    try {
      const res = await apiClient.updateCollabMember(project.id, memberId, role);
      setSession(res.session);
      toast({ kind: "success", title: "Member role updated", text: role });
    } catch (err) {
      toast({ kind: "error", title: "Could not update role", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const removeMember = async (memberId: string, name: string) => {
    if (!window.confirm(`Remove ${name} from this collaboration session?`)) return;
    setBusy(`remove-${memberId}`);
    try {
      const res = await apiClient.removeCollabMember(project.id, memberId);
      setSession(res.session);
      toast({ kind: "success", title: "Member removed", text: name });
    } catch (err) {
      toast({ kind: "error", title: "Could not remove member", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const submitProposal = async () => {
    if (!proposalTitle.trim()) {
      toast({ kind: "warn", title: "Give the proposal a title" });
      return;
    }
    const files = proposalFiles
      .filter((file) => file.path.trim())
      .map((file) => ({ path: file.path.trim(), ...(file.delete ? { delete: true } : { content: file.content }) }));
    if (files.length === 0) {
      toast({ kind: "warn", title: "Add at least one file path" });
      return;
    }
    setBusy("proposal");
    try {
      await apiClient.createCollabProposal(project.id, { title: proposalTitle.trim(), description: proposalDescription.trim() || undefined, files });
      setProposalTitle("");
      setProposalDescription("");
      setProposalFiles([{ path: "", content: "", delete: false }]);
      await loadSession();
      toast({ kind: "success", title: "Proposal submitted", text: "A reviewer or the owner can approve it before it is applied." });
    } catch (err) {
      toast({ kind: "error", title: "Could not submit proposal", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const reviewProposal = async (proposal: CollabProposal, action: "approve" | "reject") => {
    setBusy(`${action}-${proposal.id}`);
    try {
      await apiClient.reviewCollabProposal(proposal.id, action);
      await loadSession();
      toast({ kind: "success", title: action === "approve" ? "Proposal approved" : "Proposal rejected", text: proposal.title });
    } catch (err) {
      toast({ kind: "error", title: "Could not review proposal", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const applyProposal = async (proposal: CollabProposal) => {
    setBusy(`apply-${proposal.id}`);
    try {
      const res = await apiClient.applyCollabProposal(proposal.id);
      await loadSession();
      await onProjectChange();
      toast({ kind: "success", title: "Proposal applied", text: `${proposal.title} · snapshot ${res.proposal.revisionId?.slice(0, 8) || "saved"}` });
    } catch (err) {
      toast({ kind: "error", title: "Could not apply proposal", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const withdrawProposal = async (proposal: CollabProposal) => {
    setBusy(`withdraw-${proposal.id}`);
    try {
      await apiClient.withdrawCollabProposal(proposal.id);
      await loadSession();
      toast({ kind: "success", title: "Proposal withdrawn", text: proposal.title });
    } catch (err) {
      toast({ kind: "error", title: "Could not withdraw proposal", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const syncNow = async () => {
    setBusy("sync");
    try {
      const res = await apiClient.collabSync(project.id);
      setSync(res.sync);
      await onProjectChange();
      toast({ kind: "success", title: "Project synced", text: `${res.sync.files.length} files · session v${res.sync.version}` });
    } catch (err) {
      toast({ kind: "error", title: "Sync failed", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return <section className="panel v12-section"><div className="muted">Loading collaboration session…</div></section>;
  }

  if (!session) {
    return (
      <section className="panel v12-section">
        <div className="panel-head">
          <h2 className="panel-title"><Users size={18} /> Collaboration</h2>
        </div>
        {error ? (
          <div className="v12-note v12-note-warn"><XCircle size={15} /><div>{error}</div></div>
        ) : (
          <>
            <p className="muted">Start a collaboration session to invite editors, reviewers, and viewers. Proposals require approval before they change the project, and every apply creates a snapshot.</p>
            {project.profileId === profile?.id ? (
              <div className="v12-inline-form">
                <label className="field"><span>Session title (optional)</span><input value={sessionTitle} onChange={(e) => setSessionTitle(e.target.value)} placeholder={`${project.name} collaboration`} /></label>
                <button className="btn btn-primary" onClick={() => void createSession()} disabled={busy !== null}><Users size={15} /> Start collaboration</button>
              </div>
            ) : (
              <div className="v12-note"><ShieldCheck size={15} /><div>Only the project owner can start a collaboration session.</div></div>
            )}
          </>
        )}
      </section>
    );
  }

  const proposals = session.proposals || [];

  return (
    <div className="v12-collab-layout">
      <div className="v12-stack">
        <section className="panel v12-section">
          <div className="panel-head">
            <h2 className="panel-title"><Users size={18} /> {session.title} <span className="pill pill-blue">v{session.version}</span></h2>
            <div className="v12-row-actions">
              <button className="btn btn-secondary btn-sm" onClick={() => void syncNow()} disabled={busy !== null}><RefreshCw size={13} className={busy === "sync" ? "spin" : undefined} /> Sync now</button>
            </div>
          </div>
          <div className="v12-chip-row">
            <span className="pill pill-muted">Owner: {session.ownerName}</span>
            <span className="pill pill-muted">{session.members.length} members</span>
            <span className="pill pill-muted">{proposals.length} proposals</span>
            {myRole && <span className="pill pill-blue">Your role: {myRole}</span>}
          </div>
          {sync && (
            <div className="v12-note" style={{ marginTop: 8 }}>
              <History size={15} />
              <div>Synced session v{sync.version} · {sync.files.length} files · project updated {timeAgo(sync.projectUpdatedAt)}</div>
            </div>
          )}
          <div className="v12-list" style={{ marginTop: 10 }}>
            {session.members.map((member) => (
              <div className="v12-member-row" key={member.profileId}>
                <span className="v12-member-avatar" style={{ background: member.avatarColor }}>{member.avatarEmoji}</span>
                <div className="v12-row-main">
                  <div className="v12-row-title">{member.name} <span className="muted small">@{member.handle}</span></div>
                  <div className="muted small">Added {timeAgo(member.addedAt)}</div>
                </div>
                {isOwner && member.role !== "owner" ? (
                  <>
                    <select value={member.role} onChange={(e) => void updateRole(member.profileId, e.target.value as CollabRole)} disabled={busy !== null}>
                      <option value="editor">Editor</option>
                      <option value="reviewer">Reviewer</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <button className="btn btn-ghost btn-sm btn-icon" onClick={() => void removeMember(member.profileId, member.name)} disabled={busy !== null} title="Remove member" aria-label="Remove member"><Trash2 size={14} /></button>
                  </>
                ) : (
                  <span className="pill pill-muted">{member.role}</span>
                )}
              </div>
            ))}
          </div>
          {isOwner && (
            <div className="v12-inline-form" style={{ marginTop: 10 }}>
              <label className="field"><span>Invite by handle</span><input value={inviteHandle} onChange={(e) => setInviteHandle(e.target.value)} placeholder="profile_handle" /></label>
              <label className="field"><span>Role</span><select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as CollabRole)}><option value="editor">Editor</option><option value="reviewer">Reviewer</option><option value="viewer">Viewer</option></select></label>
              <button className="btn btn-primary" onClick={() => void invite()} disabled={busy !== null}><UserPlus size={15} /> Invite</button>
            </div>
          )}
        </section>

        <section className="panel v12-section">
          <div className="panel-head">
            <h2 className="panel-title"><FilePlus2 size={18} /> Proposals <span className="pill pill-muted">{proposals.length}</span></h2>
          </div>
          {proposals.length === 0 ? (
            <div className="muted">No proposals yet. Editors and the owner can submit file changes for review.</div>
          ) : (
            <div className="v12-list">
              {proposals.map((proposal) => (
                <div className="v12-row-card" key={proposal.id}>
                  <div className="v12-row-main">
                    <div className="v12-row-title">
                      {proposal.title}
                      <span className={classNames("pill", proposalClass(proposal.status))}>{proposal.status}</span>
                    </div>
                    <div className="muted small">by {proposal.authorName} · {timeAgo(proposal.createdAt)} · {proposal.files.length} file{proposal.files.length === 1 ? "" : "s"}</div>
                    {proposal.description && <div className="muted small">{proposal.description}</div>}
                    <div className="v12-chip-row">
                      {proposal.files.map((file) => <span className="format-chip" key={file.path}>{file.action === "delete" ? "delete " : ""}{file.path}</span>)}
                    </div>
                    {proposal.reviewNote && <div className="muted small">Review note: {proposal.reviewNote}</div>}
                    {proposal.appliedAt && <div className="muted small">Applied {timeAgo(proposal.appliedAt)} · snapshot {proposal.revisionId?.slice(0, 8)}</div>}
                  </div>
                  <div className="v12-row-actions">
                    {proposal.status === "pending" && canReview && (
                      <>
                        <button className="btn btn-primary btn-sm" onClick={() => void reviewProposal(proposal, "approve")} disabled={busy !== null}><CheckCircle2 size={13} /> Approve</button>
                        <button className="btn btn-secondary btn-sm" onClick={() => void reviewProposal(proposal, "reject")} disabled={busy !== null}><XCircle size={13} /> Reject</button>
                      </>
                    )}
                    {proposal.status === "pending" && proposal.authorId === profile?.id && (
                      <button className="btn btn-ghost btn-sm" onClick={() => void withdrawProposal(proposal)} disabled={busy !== null}>Withdraw</button>
                    )}
                    {proposal.status === "approved" && canApply && (
                      <button className="btn btn-primary btn-sm" onClick={() => void applyProposal(proposal)} disabled={busy !== null}><ShieldCheck size={13} /> Apply</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="v12-stack">
        <section className="panel v12-section">
          <div className="panel-head">
            <h2 className="panel-title"><Send size={18} /> New proposal</h2>
          </div>
          {!canPropose ? (
            <div className="v12-note"><ShieldCheck size={15} /><div>Your role ({myRole || "none"}) can review or view proposals but cannot submit file changes.</div></div>
          ) : (
            <div className="form-grid">
              <label className="field"><span>Title</span><input value={proposalTitle} onChange={(e) => setProposalTitle(e.target.value)} placeholder="Update the diamond name" /></label>
              <label className="field"><span>Description (optional)</span><textarea rows={2} value={proposalDescription} onChange={(e) => setProposalDescription(e.target.value)} placeholder="Why this change?" /></label>
              {proposalFiles.map((file, index) => (
                <div className="v12-proposal-file" key={index}>
                  <div className="form-grid two-col">
                    <label className="field"><span>File path</span><input value={file.path} onChange={(e) => setProposalFiles((prev) => prev.map((item, i) => (i === index ? { ...item, path: e.target.value } : item)))} placeholder="package/assets/minecraft/lang/en_us.json" /></label>
                    <label className="checkbox-row" style={{ alignSelf: "end", paddingBottom: 8 }}>
                      <input type="checkbox" checked={file.delete} onChange={(e) => setProposalFiles((prev) => prev.map((item, i) => (i === index ? { ...item, delete: e.target.checked } : item)))} />
                      Delete this file
                    </label>
                  </div>
                  {!file.delete && (
                    <label className="field"><span>Content</span><textarea rows={5} value={file.content} onChange={(e) => setProposalFiles((prev) => prev.map((item, i) => (i === index ? { ...item, content: e.target.value } : item)))} placeholder="New file content" /></label>
                  )}
                  {proposalFiles.length > 1 && (
                    <button className="btn btn-ghost btn-sm" onClick={() => setProposalFiles((prev) => prev.filter((_, i) => i !== index))}><Trash2 size={13} /> Remove file</button>
                  )}
                </div>
              ))}
              {proposalFiles.length < 10 && (
                <button className="btn btn-secondary btn-sm" onClick={() => setProposalFiles((prev) => [...prev, { path: "", content: "", delete: false }])}><FilePlus2 size={14} /> Add file</button>
              )}
              <div className="v12-section-actions">
                <button className="btn btn-primary" onClick={() => void submitProposal()} disabled={busy !== null}><Send size={15} /> Submit proposal</button>
              </div>
            </div>
          )}
        </section>
        <section className="panel v12-section">
          <div className="panel-head"><h2 className="panel-title"><ShieldCheck size={18} /> How collaboration works</h2></div>
          <div className="v12-list">
            <div className="muted small">· Owners manage members and can do everything. Editors submit and apply proposals. Reviewers approve or reject proposals. Viewers can sync and read.</div>
            <div className="muted small">· Proposals never change the project until they are approved and applied.</div>
            <div className="muted small">· Applying a proposal creates a project snapshot first, so the owner can roll it back from History.</div>
            <div className="muted small">· Lobby membership does not grant project access; collaboration is separate and explicit.</div>
          </div>
        </section>
      </div>
    </div>
  );
}
