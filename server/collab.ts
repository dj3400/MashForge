import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import type {
  CollabMember,
  CollabProposal,
  CollabProposalFile,
  CollabRole,
  CollabSession,
  CollabSyncState,
  ModProject,
  Profile,
} from "../shared/types";
import { normalizeRelativePath, safeJoin } from "./adapters/util";
import { fail, nowIso } from "./http";
import type { ModManager } from "./mods";
import type { Store } from "./store";
import type { WsHub } from "./ws";

export interface CollabManagerOptions {
  store: Store;
  mods: ModManager;
  hub: WsHub;
}

export interface InviteMemberInput {
  profileId?: string;
  handle?: string;
  role: CollabRole;
}

export interface ProposalInput {
  title: string;
  description?: string;
  files: { path: string; content?: string; base64?: string; delete?: boolean }[];
}

const ROLES: CollabRole[] = ["owner", "editor", "reviewer", "viewer"];
const MAX_PROPOSAL_FILES = 50;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;

function normalizeRelative(input: string): string | null {
  const rel = normalizeRelativePath(input);
  if (!rel || rel.split("/")[0] === ".mashforge") return null;
  return rel;
}

function memberFromProfile(profile: Profile, role: CollabRole, invitedBy: string): CollabMember {
  return {
    profileId: profile.id,
    name: profile.name,
    handle: profile.handle,
    avatarColor: profile.avatarColor,
    avatarEmoji: profile.avatarEmoji,
    role,
    addedAt: nowIso(),
    invitedBy,
  };
}

export class CollabManager {
  private readonly store: Store;
  private readonly mods: ModManager;
  private readonly hub: WsHub;

  constructor(options: CollabManagerOptions) {
    this.store = options.store;
    this.mods = options.mods;
    this.hub = options.hub;
  }

  private emit(session: CollabSession, proposal?: CollabProposal | null): void {
    this.store.scheduleSave();
    this.hub.sendToProfiles(
      session.members.map((member) => member.profileId),
      { type: "collab:update", session: this.decorate(session), proposal: proposal ?? null },
    );
  }

  private decorate(session: CollabSession): CollabSession {
    return {
      ...session,
      proposals: this.store
        .getCollabProposals(session.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    };
  }

  private member(session: CollabSession, profileId: string): CollabMember | undefined {
    return session.members.find((member) => member.profileId === profileId);
  }

  private requireMember(session: CollabSession, profile: Profile, roles?: CollabRole[]): CollabMember {
    const member = this.member(session, profile.id);
    if (!member) fail(403, "COLLAB_FORBIDDEN", "You are not a member of this project collaboration session");
    if (roles && !roles.includes(member.role)) fail(403, "COLLAB_FORBIDDEN", `This action requires one of these roles: ${roles.join(", ")}`);
    return member;
  }

  private projectFor(profile: Profile, projectId: string): ModProject {
    return this.mods.getProject(profile, projectId);
  }

  private projectById(projectId: string): ModProject {
    const project = this.store.db.modProjects.find((item) => item.id === projectId);
    if (!project) fail(404, "PROJECT_NOT_FOUND", "Mod project not found");
    return project;
  }

  private ownerFor(project: ModProject): Profile {
    const owner = this.store.findProfile(project.profileId);
    if (!owner) fail(404, "PROFILE_NOT_FOUND", "Project owner profile not found");
    return owner;
  }

  async ensureSession(profile: Profile, projectId: string, title?: string): Promise<CollabSession> {
    const existing = this.store.findCollabSessionByProject(projectId);
    if (existing) {
      if (!this.member(existing, profile.id)) fail(403, "COLLAB_FORBIDDEN", "You are not a member of this project collaboration session");
      return this.decorate(existing);
    }
    const project = this.projectFor(profile, projectId);
    if (project.profileId !== profile.id) fail(403, "COLLAB_FORBIDDEN", "Only the project owner can create a collaboration session");
    const now = nowIso();
    const session: CollabSession = {
      id: crypto.randomUUID(),
      projectId: project.id,
      projectName: project.name,
      ownerId: profile.id,
      ownerName: profile.name,
      title: (title || `${project.name} collaboration`).trim().slice(0, 120),
      members: [memberFromProfile(profile, "owner", profile.id)],
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    this.store.addCollabSession(session);
    this.emit(session);
    return this.decorate(session);
  }

  getSession(profile: Profile, projectId: string): CollabSession {
    const session = this.store.findCollabSessionByProject(projectId);
    if (!session) fail(404, "COLLAB_NOT_FOUND", "No collaboration session exists for this project");
    this.requireMember(session, profile);
    return this.decorate(session);
  }

  listSessions(profile: Profile): CollabSession[] {
    return this.store
      .getCollabSessions()
      .filter((session) => Boolean(this.member(session, profile.id)))
      .map((session) => this.decorate(session))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async invite(profile: Profile, projectId: string, input: InviteMemberInput): Promise<CollabSession> {
    const session = this.store.findCollabSessionByProject(projectId);
    if (!session) fail(404, "COLLAB_NOT_FOUND", "Create a collaboration session first");
    this.requireMember(session, profile, ["owner"]);
    if (!ROLES.includes(input.role) || input.role === "owner") fail(400, "INVALID_INPUT", "role must be editor, reviewer, or viewer");
    const target = input.profileId ? this.store.findProfile(input.profileId) : input.handle ? this.store.findProfileByHandle(input.handle) : undefined;
    if (!target) fail(404, "PROFILE_NOT_FOUND", "Profile not found");
    if (target.isBot) fail(400, "INVALID_INPUT", "Bots cannot collaborate on projects");
    const existing = this.member(session, target.id);
    if (existing) {
      if (existing.role === "owner") fail(400, "INVALID_INPUT", "The project owner role cannot be changed");
      existing.role = input.role;
    } else {
      session.members.push(memberFromProfile(target, input.role, profile.id));
    }
    session.version += 1;
    session.updatedAt = nowIso();
    this.emit(session);
    return this.decorate(session);
  }

  async updateMember(profile: Profile, projectId: string, memberId: string, role: CollabRole): Promise<CollabSession> {
    const session = this.store.findCollabSessionByProject(projectId);
    if (!session) fail(404, "COLLAB_NOT_FOUND", "No collaboration session exists for this project");
    this.requireMember(session, profile, ["owner"]);
    if (!ROLES.includes(role) || role === "owner") fail(400, "INVALID_INPUT", "role must be editor, reviewer, or viewer");
    const member = this.member(session, memberId);
    if (!member) fail(404, "MEMBER_NOT_FOUND", "Collaboration member not found");
    if (member.role === "owner") fail(400, "INVALID_INPUT", "The project owner role cannot be changed");
    member.role = role;
    session.version += 1;
    session.updatedAt = nowIso();
    this.emit(session);
    return this.decorate(session);
  }

  async removeMember(profile: Profile, projectId: string, memberId: string): Promise<CollabSession> {
    const session = this.store.findCollabSessionByProject(projectId);
    if (!session) fail(404, "COLLAB_NOT_FOUND", "No collaboration session exists for this project");
    this.requireMember(session, profile, ["owner"]);
    const member = this.member(session, memberId);
    if (!member) fail(404, "MEMBER_NOT_FOUND", "Collaboration member not found");
    if (member.role === "owner") fail(400, "INVALID_INPUT", "The project owner cannot be removed");
    session.members = session.members.filter((item) => item.profileId !== memberId);
    session.version += 1;
    session.updatedAt = nowIso();
    this.emit(session);
    return this.decorate(session);
  }

  async createProposal(profile: Profile, projectId: string, input: ProposalInput): Promise<CollabProposal> {
    const session = this.store.findCollabSessionByProject(projectId);
    if (!session) fail(404, "COLLAB_NOT_FOUND", "No collaboration session exists for this project");
    this.requireMember(session, profile, ["owner", "editor"]);
    const title = input.title.trim().slice(0, 160);
    if (!title) fail(400, "INVALID_INPUT", "title is required");
    if (!Array.isArray(input.files) || input.files.length === 0) fail(400, "INVALID_INPUT", "At least one file change is required");
    if (input.files.length > MAX_PROPOSAL_FILES) fail(400, "TOO_MANY_FILES", `A proposal can contain at most ${MAX_PROPOSAL_FILES} files`);
    let total = 0;
    const files: CollabProposalFile[] = [];
    for (const raw of input.files) {
      const rel = normalizeRelative(raw.path);
      if (!rel) fail(400, "INVALID_PATH", `Unsafe proposal path: ${raw.path}`);
      if (raw.delete) {
        files.push({ path: rel, action: "delete" });
        continue;
      }
      if (raw.base64 !== undefined) {
        const buffer = Buffer.from(raw.base64, "base64");
        if (buffer.length > MAX_FILE_BYTES) fail(413, "FILE_TOO_LARGE", `${rel} is larger than 2 MB`);
        total += buffer.length;
        if (total > MAX_TOTAL_BYTES) fail(413, "PROPOSAL_TOO_LARGE", "Proposal exceeds 10 MB");
        files.push({ path: rel, action: "write", base64: raw.base64, sizeBytes: buffer.length });
      } else {
        const content = raw.content ?? "";
        const size = Buffer.byteLength(content);
        if (size > MAX_FILE_BYTES) fail(413, "FILE_TOO_LARGE", `${rel} is larger than 2 MB`);
        total += size;
        if (total > MAX_TOTAL_BYTES) fail(413, "PROPOSAL_TOO_LARGE", "Proposal exceeds 10 MB");
        files.push({ path: rel, action: "write", content, sizeBytes: size });
      }
    }
    const now = nowIso();
    const proposal: CollabProposal = {
      id: crypto.randomUUID(),
      sessionId: session.id,
      projectId: session.projectId,
      authorId: profile.id,
      authorName: profile.name,
      title,
      description: (input.description || "").trim().slice(0, 2000),
      files,
      status: "pending",
      createdAt: now,
      updatedAt: now,
      reviewedBy: null,
      reviewedByName: null,
      reviewedAt: null,
      reviewNote: null,
      appliedAt: null,
      appliedBy: null,
      revisionId: null,
    };
    this.store.addCollabProposal(proposal);
    session.version += 1;
    session.updatedAt = now;
    this.emit(session, proposal);
    return proposal;
  }

  async reviewProposal(profile: Profile, proposalId: string, action: "approve" | "reject", note?: string): Promise<CollabProposal> {
    const proposal = this.store.findCollabProposal(proposalId);
    if (!proposal) fail(404, "PROPOSAL_NOT_FOUND", "Proposal not found");
    const session = this.store.findCollabSession(proposal.sessionId);
    if (!session) fail(404, "COLLAB_NOT_FOUND", "Collaboration session not found");
    const member = this.requireMember(session, profile, ["owner", "reviewer"]);
    if (proposal.status !== "pending") fail(400, "PROPOSAL_NOT_PENDING", "Only pending proposals can be reviewed");
    if (member.role === "reviewer" && proposal.authorId === profile.id) fail(403, "COLLAB_FORBIDDEN", "Reviewers cannot approve or reject their own proposal");
    proposal.status = action === "approve" ? "approved" : "rejected";
    proposal.reviewedBy = profile.id;
    proposal.reviewedByName = profile.name;
    proposal.reviewedAt = nowIso();
    proposal.reviewNote = (note || "").trim().slice(0, 1000) || null;
    proposal.updatedAt = nowIso();
    session.version += 1;
    session.updatedAt = nowIso();
    this.emit(session, proposal);
    return proposal;
  }

  async withdrawProposal(profile: Profile, proposalId: string): Promise<CollabProposal> {
    const proposal = this.store.findCollabProposal(proposalId);
    if (!proposal) fail(404, "PROPOSAL_NOT_FOUND", "Proposal not found");
    const session = this.store.findCollabSession(proposal.sessionId);
    if (!session) fail(404, "COLLAB_NOT_FOUND", "Collaboration session not found");
    this.requireMember(session, profile);
    if (proposal.authorId !== profile.id) fail(403, "COLLAB_FORBIDDEN", "Only the proposal author can withdraw it");
    if (proposal.status !== "pending") fail(400, "PROPOSAL_NOT_PENDING", "Only pending proposals can be withdrawn");
    proposal.status = "withdrawn";
    proposal.updatedAt = nowIso();
    session.version += 1;
    session.updatedAt = nowIso();
    this.emit(session, proposal);
    return proposal;
  }

  private readonly applyingProposals = new Set<string>();

  async applyProposal(profile: Profile, proposalId: string): Promise<{ proposal: CollabProposal; project: ModProject; session: CollabSession }> {
    if (this.applyingProposals.has(proposalId)) {
      fail(409, "PROPOSAL_APPLYING", "This proposal is already being applied");
    }
    const proposal = this.store.findCollabProposal(proposalId);
    if (!proposal) fail(404, "PROPOSAL_NOT_FOUND", "Proposal not found");
    const session = this.store.findCollabSession(proposal.sessionId);
    if (!session) fail(404, "COLLAB_NOT_FOUND", "Collaboration session not found");
    this.requireMember(session, profile, ["owner", "editor"]);
    if (proposal.status !== "approved") fail(400, "PROPOSAL_NOT_APPROVED", "The proposal must be approved before it can be applied");
    for (const file of proposal.files) {
      const rel = normalizeRelative(file.path);
      if (!rel) fail(400, "INVALID_PATH", `Unsafe proposal path: ${file.path}`);
      if (file.action === "delete" && rel.toLowerCase() === "mashforge.mod.json") {
        fail(400, "PROTECTED_FILE", "Cannot delete mashforge.mod.json");
      }
    }
    this.applyingProposals.add(proposalId);
    try {
      const projectRecord = this.projectById(proposal.projectId);
      const owner = this.ownerFor(projectRecord);
      const project = await this.mods.getProjectDetail(owner, proposal.projectId);
      const revision = await this.mods.snapshotProject(project, `Before collaborative proposal: ${proposal.title}`, proposal.id);
      for (const file of proposal.files) {
        const rel = normalizeRelative(file.path);
        if (!rel) fail(400, "INVALID_PATH", `Unsafe proposal path: ${file.path}`);
        const target = safeJoin(project.dir, rel);
        if (file.action === "delete") {
          await fsp.rm(target, { force: true }).catch(() => undefined);
          continue;
        }
        await fsp.mkdir(path.dirname(target), { recursive: true });
        if (file.base64 !== undefined) await fsp.writeFile(target, Buffer.from(file.base64, "base64"));
        else await fsp.writeFile(target, file.content ?? "", "utf8");
      }
      const refreshed = await this.mods.getProjectDetail(owner, project.id);
      refreshed.status = "draft";
      refreshed.updatedAt = nowIso();
      proposal.status = "applied";
      proposal.appliedAt = nowIso();
      proposal.appliedBy = profile.id;
      proposal.revisionId = revision.id;
      proposal.updatedAt = nowIso();
      session.version += 1;
      session.updatedAt = nowIso();
      this.store.scheduleSave();
      this.emit(session, proposal);
      return { proposal, project: refreshed, session: this.decorate(session) };
    } finally {
      this.applyingProposals.delete(proposalId);
    }
  }

  async sync(profile: Profile, projectId: string): Promise<CollabSyncState> {
    const session = this.store.findCollabSessionByProject(projectId);
    if (!session) fail(404, "COLLAB_NOT_FOUND", "No collaboration session exists for this project");
    this.requireMember(session, profile);
    const projectRecord = this.projectById(projectId);
    const owner = this.ownerFor(projectRecord);
    const project = await this.mods.getProjectDetail(owner, projectId);
    return {
      sessionId: session.id,
      version: session.version,
      updatedAt: session.updatedAt,
      projectUpdatedAt: project.updatedAt,
      files: project.files,
    };
  }
}
