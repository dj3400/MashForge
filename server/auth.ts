import crypto from "node:crypto";
import type { Request } from "express";
import type { AuthSessionInfo, Profile } from "../shared/types";
import { fail, nowIso } from "./http";
import type { AuthSessionRecord, ProfileAuth, Store } from "./store";

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 8;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export interface AuthManagerOptions {
  sessionTtlMs?: number;
}

export interface SessionMeta {
  deviceName?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

export interface AuthenticatedRequest {
  profile: Profile;
  session: AuthSessionRecord;
  token: string;
}

export function isLoopbackAddress(address: string | undefined | null): boolean {
  if (!address) return false;
  const normalized = address.replace(/^::ffff:/i, "").trim().toLowerCase();
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost";
}

const PROXY_HEADERS = [
  "cf-connecting-ip",
  "cf-ray",
  "x-forwarded-for",
  "x-real-ip",
  "forwarded",
  "true-client-ip",
  "x-forwarded-host",
  "x-forwarded-proto",
];

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

export function isLocalRequest(req: Request): boolean {
  if (!isLoopbackAddress(req.socket.remoteAddress)) return false;
  for (const header of PROXY_HEADERS) {
    if (req.headers[header] !== undefined) return false;
  }
  const secFetchSite = String(req.headers["sec-fetch-site"] ?? "").toLowerCase();
  const origin = req.headers.origin;
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      if (!isLoopbackHostname(parsed.hostname)) return false;
      const hostHeader = String(req.headers.host ?? "").toLowerCase();
      if (hostHeader && parsed.host.toLowerCase() === hostHeader) {
        if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none" && secFetchSite !== "same-site") {
          return false;
        }
        return true;
      }
      const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
      if (port === "5180" || port === "5173") return true;
      return false;
    } catch {
      return false;
    }
  }
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") return false;
  return true;
}

export function clientAddress(req: {
  socket: { remoteAddress?: string | null };
  headers: Record<string, string | string[] | undefined>;
}): string {
  const remote = req.socket.remoteAddress || "unknown";
  const trustProxy = Boolean(
    (process.env.MASHFORGE_PUBLIC_URL ?? "").trim() || process.env.MASHFORGE_TRUST_PROXY === "1",
  );
  if (trustProxy && isLoopbackAddress(remote)) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf.trim()) return cf.trim();
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  }
  return remote;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }).toString("hex");
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${hash}`;
}

export function verifyPasswordHash(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expected = Buffer.from(parts[5], "hex");
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || expected.length === 0) return false;
  try {
    const actual = crypto.scryptSync(password, salt, expected.length, { N: n, r, p });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

function defaultAuth(): ProfileAuth {
  return {
    passwordHash: null,
    passwordUpdatedAt: null,
    failedAttempts: 0,
    lockedUntil: null,
  };
}

function publicSession(record: AuthSessionRecord, currentSessionId?: string): AuthSessionInfo {
  return {
    id: record.id,
    profileId: record.profileId,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    lastUsedAt: record.lastUsedAt,
    deviceName: record.deviceName ?? null,
    current: currentSessionId ? record.id === currentSessionId : undefined,
  };
}

export class AuthManager {
  private readonly store: Store;
  private readonly sessionTtlMs: number;

  constructor(store: Store, options: AuthManagerOptions = {}) {
    this.store = store;
    this.sessionTtlMs = options.sessionTtlMs ?? SESSION_TTL_MS;
    this.store.pruneAuthSessions();
  }

  hasPassword(profileId: string): boolean {
    return Boolean(this.store.getAuth(profileId)?.passwordHash);
  }

  ensureAuthRecord(profileId: string): ProfileAuth {
    const existing = this.store.getAuth(profileId);
    if (existing) return existing;
    return this.store.setAuth(profileId, defaultAuth());
  }

  passwordStatus(profileId: string): { hasPassword: boolean; lockedUntil: string | null } {
    const auth = this.store.getAuth(profileId);
    return { hasPassword: Boolean(auth?.passwordHash), lockedUntil: auth?.lockedUntil ?? null };
  }

  setPassword(profileId: string, newPassword: string, currentPassword?: string, currentSessionId?: string): { hasPassword: true } {
    if (typeof newPassword !== "string" || newPassword.length < MIN_PASSWORD_LENGTH) {
      fail(400, "WEAK_PASSWORD", `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
    if (newPassword.length > 256) fail(400, "INVALID_PASSWORD", "Password is too long");
    const existing = this.store.getAuth(profileId);
    if (existing?.passwordHash) {
      if (!currentPassword || !verifyPasswordHash(currentPassword, existing.passwordHash)) {
        fail(403, "INVALID_CURRENT_PASSWORD", "Current password is incorrect");
      }
    }
    const auth: ProfileAuth = {
      ...(existing ?? defaultAuth()),
      passwordHash: hashPassword(newPassword),
      passwordUpdatedAt: nowIso(),
      failedAttempts: 0,
      lockedUntil: null,
    };
    this.store.setAuth(profileId, auth);
    if (currentSessionId) this.store.revokeAuthSessions(profileId, currentSessionId);
    return { hasPassword: true };
  }

  private verifyPassword(profileId: string, password: string): { ok: true } | { ok: false; code: string; message: string; lockedUntil?: string } {
    const auth = this.store.getAuth(profileId);
    if (!auth?.passwordHash) {
      return { ok: false, code: "PASSWORD_NOT_SET", message: "This profile has no network password yet. Set one on the original device first." };
    }
    const now = Date.now();
    if (auth.lockedUntil && Date.parse(auth.lockedUntil) > now) {
      return { ok: false, code: "ACCOUNT_LOCKED", message: "Too many failed sign-in attempts. Try again later.", lockedUntil: auth.lockedUntil };
    }
    const baseAttempts = auth.lockedUntil && Date.parse(auth.lockedUntil) <= now ? 0 : (auth.failedAttempts ?? 0);
    if (!verifyPasswordHash(password, auth.passwordHash)) {
      const failedAttempts = baseAttempts + 1;
      const lockedUntil = failedAttempts >= MAX_FAILED_ATTEMPTS ? new Date(now + LOCKOUT_MS).toISOString() : null;
      this.store.setAuth(profileId, { ...auth, failedAttempts, lockedUntil });
      return {
        ok: false,
        code: lockedUntil ? "ACCOUNT_LOCKED" : "INVALID_CREDENTIALS",
        message: lockedUntil ? "Too many failed sign-in attempts. Try again later." : "Invalid handle or password",
        lockedUntil: lockedUntil ?? undefined,
      };
    }
    if (auth.failedAttempts > 0 || auth.lockedUntil) {
      this.store.setAuth(profileId, { ...auth, failedAttempts: 0, lockedUntil: null });
    }
    return { ok: true };
  }

  createSession(profileId: string, meta: SessionMeta = {}): { token: string; session: AuthSessionRecord } {
    this.store.pruneAuthSessions();
    const token = crypto.randomBytes(32).toString("base64url");
    const now = Date.now();
    const record: AuthSessionRecord = {
      id: crypto.randomUUID(),
      profileId,
      tokenHash: hashToken(token),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.sessionTtlMs).toISOString(),
      lastUsedAt: new Date(now).toISOString(),
      revokedAt: null,
      deviceName: meta.deviceName?.trim().slice(0, 120) || null,
      ip: meta.ip?.slice(0, 80) || null,
      userAgent: meta.userAgent?.slice(0, 300) || null,
    };
    this.store.addAuthSession(record);
    return { token, session: record };
  }

  login(handle: string, password: string, meta: SessionMeta = {}): { profile: Profile; token: string; session: AuthSessionRecord } {
    const profile = this.store.findProfileByHandle(handle);
    if (!profile || profile.isBot) {
      fail(401, "INVALID_CREDENTIALS", "Invalid handle or password");
    }
    const verified = this.verifyPassword(profile.id, password);
    if (!verified.ok) {
      const status = verified.code === "ACCOUNT_LOCKED" ? 429 : verified.code === "PASSWORD_NOT_SET" ? 403 : 401;
      fail(status, verified.code, verified.message);
    }
    const created = this.createSession(profile.id, meta);
    return { profile, token: created.token, session: created.session };
  }

  validateToken(token: string | undefined | null): { profile: Profile; session: AuthSessionRecord } | null {
    if (!token) return null;
    const record = this.store.findAuthSessionByTokenHash(hashToken(token));
    if (!record || record.revokedAt) return null;
    const now = Date.now();
    if (Date.parse(record.expiresAt) <= now) return null;
    const profile = this.store.findProfile(record.profileId);
    if (!profile || profile.isBot) return null;
    if (now - Date.parse(record.lastUsedAt) > 60_000) {
      record.lastUsedAt = new Date(now).toISOString();
      this.store.scheduleSave();
    }
    return { profile, session: record };
  }

  authenticateRequest(req: Request): AuthenticatedRequest | null {
    const header = req.header("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!match) return null;
    const token = match[1].trim();
    const validated = this.validateToken(token);
    if (!validated) return null;
    return { ...validated, token };
  }

  sessionInfo(record: AuthSessionRecord, currentSessionId?: string): AuthSessionInfo {
    return publicSession(record, currentSessionId);
  }

  listSessions(profileId: string, currentSessionId?: string): AuthSessionInfo[] {
    const now = Date.now();
    return this.store
      .listAuthSessions(profileId)
      .filter((session) => !session.revokedAt && Date.parse(session.expiresAt) > now)
      .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))
      .map((session) => publicSession(session, currentSessionId));
  }

  revokeSession(profileId: string, sessionId: string): boolean {
    return this.store.revokeAuthSession(sessionId, profileId);
  }

  revokeOtherSessions(profileId: string, currentSessionId: string): number {
    return this.store.revokeAuthSessions(profileId, currentSessionId);
  }

  localClaim(profileId: string, meta: SessionMeta = {}): { profile: Profile; token: string; session: AuthSessionRecord } {
    const profile = this.store.findProfile(profileId);
    if (!profile || profile.isBot) fail(404, "NO_PROFILE", "No profile");
    if (this.store.getAuth(profileId)) {
      fail(409, "AUTH_ALREADY_INITIALIZED", "This profile already has authentication configured. Sign in with its password.");
    }
    this.store.setAuth(profileId, defaultAuth());
    const created = this.createSession(profileId, meta);
    return { profile, token: created.token, session: created.session };
  }

  localSignIn(profileId: string, meta: SessionMeta = {}): { profile: Profile; token: string; session: AuthSessionRecord } {
    const profile = this.store.findProfile(profileId);
    if (!profile || profile.isBot) fail(404, "NO_PROFILE", "No profile");
    if (!this.store.getAuth(profileId)) this.store.setAuth(profileId, defaultAuth());
    const created = this.createSession(profileId, meta);
    return { profile, token: created.token, session: created.session };
  }
}
