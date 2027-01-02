import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";
const dataDir = process.env.MASHFORGE_ONLINE_DATA_DIR || path.join(os.homedir(), ".mashforge", "online-data");
const port = Number(process.env.MASHFORGE_ONLINE_PORT || process.env.MASHFORGE_PORT || 8787);
const localUrl = `http://127.0.0.1:${port}`;
const binName = isWin ? "cloudflared.exe" : "cloudflared";
const cloudflared =
  process.env.CLOUDFLARED_BIN ||
  process.env.MASHFORGE_CLOUDFLARED ||
  process.env.CLOUDFLARED_PATH ||
  path.join(os.homedir(), ".mashforge", "bin", binName);
const discoveryFile = path.join(repoRoot, "public-server.json");
const serverEntry = path.join(repoRoot, "dist-server", "server.mjs");
const dbFile = path.join(dataDir, "mashforge-db.json");
const backupDir = path.join(dataDir, "backups");

let tunnelProc = null;
let serverProc = null;
let tunnelUrl = null;
let serverPublicUrl = null;
let lastPublishedUrl = null;
let lastBackupHash = null;
let consecutiveTunnelFailures = 0;
let tunnelStartedAt = 0;
let lastVerifiedUrl = null;
let busy = false;
let stopping = false;

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function killTree(proc) {
  if (!proc || !proc.pid || proc.exitCode !== null) return;
  if (isWin) {
    try {
      spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {
      try { proc.kill(); } catch {}
    }
  } else {
    try { proc.kill("SIGTERM"); } catch {}
  }
}

async function stopServerGracefully(proc) {
  if (!proc || !proc.pid || proc.exitCode !== null) return;
  // Preferred: ask the server itself to flush its DB and exit cleanly.
  // On Windows, SIGTERM delivered via proc.kill() does not run Node
  // signal handlers, and a hard taskkill /F can lose writes that have
  // not been flushed yet - the HTTP shutdown endpoint avoids both.
  try {
    await fetch(`${localUrl}/api/host-shutdown`, {
      method: "POST",
      headers: { "x-mashforge-host-token": process.env.MASHFORGE_HOST_TOKEN || "" },
      signal: AbortSignal.timeout(3000),
    });
  } catch {}
  let deadline = Date.now() + 8000;
  while (proc.exitCode === null && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (proc.exitCode === null) {
    try { proc.kill("SIGTERM"); } catch {}
    deadline = Date.now() + 3000;
    while (proc.exitCode === null && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (proc.exitCode === null) killTree(proc);
}

async function waitForPublicHealth(url, timeoutMs = 240000) {
  // trycloudflare quick-tunnel DNS can take minutes to publish. Publishing
  // (or restarting) before the name resolves sends clients to a dead URL.
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.ok === true) return true;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

async function waitForHealth(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const data = await res.json();
        if (data && data.ok === true) return true;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

function startTunnel() {
  return new Promise((resolve, reject) => {
    const proc = spawn(cloudflared, ["tunnel", "--url", localUrl, "--no-autoupdate"], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    tunnelProc = proc;
    let buffer = "";
    let settled = false;
    let timer = null;
    const onData = (chunk) => {
      if (settled) return;
      buffer += chunk.toString();
      if (buffer.length > 64 * 1024) buffer = buffer.slice(-16 * 1024);
      const match = buffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (match) {
        settled = true;
        if (timer) clearTimeout(timer);
        buffer = "";
        tunnelUrl = match[0];
        tunnelStartedAt = Date.now();
        consecutiveTunnelFailures = 0;
        log("Tunnel URL:", tunnelUrl);
        resolve(tunnelUrl);
      }
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    proc.on("error", (err) => {
      if (!settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        if (tunnelProc === proc) tunnelProc = null;
        reject(err);
      }
    });
    proc.on("exit", (code) => {
      log("cloudflared exited", code);
      if (tunnelProc === proc) {
        tunnelProc = null;
        tunnelUrl = null;
      }
      if (!settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        reject(new Error(`cloudflared exited before printing a URL (${code})`));
      }
    });
    timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        killTree(proc);
        if (tunnelProc === proc) tunnelProc = null;
        reject(new Error("cloudflared did not print a URL within 30s"));
      }
    }, 30000);
  });
}

function startServer(publicUrl) {
  const env = {
    ...process.env,
    MASHFORGE_DATA_DIR: dataDir,
    MASHFORGE_PUBLIC_URL: publicUrl,
    MASHFORGE_HOST_TOKEN: process.env.MASHFORGE_HOST_TOKEN || "",
    MASHFORGE_HOST: "127.0.0.1",
    PORT: String(port),
  };
  const proc = spawn(process.execPath, [serverEntry], {
    cwd: repoRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  proc.stdout.on("data", (d) => process.stdout.write(`[server] ${d}`));
  proc.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  proc.on("exit", (code) => {
    log("server exited", code);
    if (serverProc === proc) serverProc = null;
  });
  serverProc = proc;
  serverPublicUrl = publicUrl;
  log("Server started on", localUrl, "public", publicUrl);
}

function isValidPublicUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" && Boolean(parsed.hostname) && parsed.hostname.includes(".");
  } catch {
    return false;
  }
}

let lastPushAttemptAt = 0;
let pushBackoffMs = 5000;

function publishDiscovery(url) {
  if (!isValidPublicUrl(url)) {
    log("Skipping discovery publish: invalid tunnel URL", url);
    return;
  }
  if (lastPublishedUrl === url) return;
  const now = Date.now();
  if (now - lastPushAttemptAt < pushBackoffMs) return;
  lastPushAttemptAt = now;
  let current = null;
  try { current = JSON.parse(fs.readFileSync(discoveryFile, "utf8")); } catch {}
  const needsWrite = !current || current.url !== url || current.localUrl !== localUrl;
  if (needsWrite) {
    const content = `${JSON.stringify({ url, localUrl, updatedAt: new Date().toISOString() }, null, 2)}\n`;
    fs.writeFileSync(discoveryFile, content);
  }
  if (process.env.MASHFORGE_AUTO_PUBLISH === "0") {
    lastPublishedUrl = url;
    pushBackoffMs = 5000;
    log("Discovery file updated locally (auto publish disabled)");
    return;
  }
  const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  const git = (...args) =>
    spawnSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      windowsHide: true,
      timeout: 20000,
      env: gitEnv,
    });
  const add = git("add", "--", "public-server.json");
  const commit = git("commit", "--only", "-m", "Update shared server URL", "--", "public-server.json");
  const push = git("push", "origin", "main");
  log("Discovery published:", add.status, commit.status, push.status, (push.stderr || "").trim().slice(-200));
  if (push.status === 0) {
    lastPublishedUrl = url;
    pushBackoffMs = 5000;
  } else {
    pushBackoffMs = Math.min(pushBackoffMs * 2, 120000);
    log(`Discovery push failed; retrying in ${Math.round(pushBackoffMs / 1000)}s.`);
  }
}

function backupDatabase() {
  try {
    if (!fs.existsSync(dbFile)) return;
    const raw = fs.readFileSync(dbFile, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.profiles)) {
      log("Backup skipped: database JSON failed sanity check");
      return;
    }
    const hash = crypto.createHash("sha256").update(raw, "utf8").digest("hex");
    if (hash === lastBackupHash) return;
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const target = path.join(backupDir, `mashforge-db-${stamp}.json`);
    fs.writeFileSync(target, raw, "utf8");
    lastBackupHash = hash;
    const backups = fs.readdirSync(backupDir).filter((name) => name.startsWith("mashforge-db-") && name.endsWith(".json")).sort();
    for (const old of backups.slice(0, Math.max(0, backups.length - 30))) {
      try { fs.rmSync(path.join(backupDir, old), { force: true }); } catch {}
    }
  } catch (err) {
    log("Backup error:", err && err.message ? err.message : String(err));
  }
}

async function probeTunnelHealth() {
  if (!tunnelUrl || !serverProc || stopping || busy) return;
  // DNS for a fresh quick tunnel may take ~3 minutes to publish; do not
  // count failures (or restart) during that window.
  if (tunnelStartedAt && Date.now() - tunnelStartedAt < 300000) return;
  try {
    const res = await fetch(`${tunnelUrl}/api/health`, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const data = await res.json();
      if (data && data.ok === true) {
        consecutiveTunnelFailures = 0;
        return;
      }
    }
  } catch {}
  consecutiveTunnelFailures += 1;
  log(`Tunnel health probe failed (${consecutiveTunnelFailures}/3) for ${tunnelUrl}`);
  if (consecutiveTunnelFailures >= 3) {
    log("Restarting unresponsive tunnel...");
    killTree(tunnelProc);
    tunnelProc = null;
    tunnelUrl = null;
    consecutiveTunnelFailures = 0;
  }
}

async function ensureHost() {
  if (busy || stopping) return;
  busy = true;
  try {
    if (!fs.existsSync(serverEntry)) throw new Error(`Missing ${serverEntry}; run npm run build first`);
    fs.mkdirSync(dataDir, { recursive: true });
    if (!tunnelProc || !tunnelUrl) {
      tunnelUrl = null;
      await startTunnel();
    }
    const activeTunnelUrl = tunnelUrl;
    if (!isValidPublicUrl(activeTunnelUrl)) {
      throw new Error("Tunnel did not yield a valid HTTPS URL");
    }
    if (!serverProc || serverPublicUrl !== activeTunnelUrl) {
      await stopServerGracefully(serverProc);
      serverProc = null;
      startServer(activeTunnelUrl);
      const healthy = await waitForHealth(localUrl, 15000);
      if (!healthy) {
        throw new Error(`Local MashForge server on ${localUrl} failed to become healthy`);
      }
    }
    const publicHealthy = await waitForPublicHealth(activeTunnelUrl, 180000);
    if (!publicHealthy) {
      // This hostname never published (seen repeatedly with quick tunnels:
      // ~1 in 6 publishes). Restarting gives a fresh name a chance to
      // publish, while discovery keeps pointing at the last verified URL.
      log(`Public tunnel URL ${activeTunnelUrl} never published within 180s; restarting tunnel for a fresh hostname. Last verified URL remains published: ${lastVerifiedUrl || '(none)'}`);
      killTree(tunnelProc);
      tunnelProc = null;
      tunnelUrl = null;
      tunnelStartedAt = 0;
      return;
    }
    lastVerifiedUrl = activeTunnelUrl;
    publishDiscovery(activeTunnelUrl);
  } catch (err) {
    log("Host error:", err && err.message ? err.message : String(err));
  } finally {
    busy = false;
  }
}

async function handleShutdown() {
  if (stopping) return;
  stopping = true;
  await stopServerGracefully(serverProc);
  killTree(tunnelProc);
  process.exit(0);
}

process.on("SIGINT", () => { void handleShutdown(); });
process.on("SIGTERM", () => { void handleShutdown(); });

log("Starting MashForge shared host", { repoRoot, dataDir, port, cloudflared });
backupDatabase();
await ensureHost();
setInterval(() => { void ensureHost(); }, 5000);
setInterval(() => { void probeTunnelHealth(); }, 30000);
setInterval(() => { backupDatabase(); }, 60000);
