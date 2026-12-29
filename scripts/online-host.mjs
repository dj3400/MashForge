import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = process.env.MASHFORGE_ONLINE_DATA_DIR || path.join(os.homedir(), ".mashforge", "online-data");
const port = Number(process.env.MASHFORGE_ONLINE_PORT || 8787);
const localUrl = `http://127.0.0.1:${port}`;
const cloudflared = process.env.CLOUDFLARED_BIN || path.join(os.homedir(), ".mashforge", "bin", "cloudflared.exe");
const discoveryFile = path.join(repoRoot, "public-server.json");
const serverEntry = path.join(repoRoot, "dist-server", "server.mjs");
const dbFile = path.join(dataDir, "mashforge-db.json");
const backupDir = path.join(dataDir, "backups");

let tunnelProc = null;
let serverProc = null;
let tunnelUrl = null;
let serverPublicUrl = null;
let lastPublishedUrl = null;
let busy = false;
let stopping = false;

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function killTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } catch {
    try { proc.kill(); } catch {}
  }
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
    const onData = (chunk) => {
      const text = chunk.toString();
      buffer += text;
      const match = buffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (match && !settled) {
        settled = true;
        tunnelUrl = match[0];
        log("Tunnel URL:", tunnelUrl);
        resolve(tunnelUrl);
      }
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    proc.on("error", (err) => {
      if (!settled) { settled = true; reject(err); }
    });
    proc.on("exit", (code) => {
      log("cloudflared exited", code);
      if (tunnelProc === proc) tunnelProc = null;
      if (!settled) { settled = true; reject(new Error(`cloudflared exited before printing a URL (${code})`)); }
    });
    setTimeout(() => {
      if (!settled) { settled = true; reject(new Error("cloudflared did not print a URL within 30s")); }
    }, 30000);
  });
}

function startServer(publicUrl) {
  const env = {
    ...process.env,
    MASHFORGE_DATA_DIR: dataDir,
    MASHFORGE_PUBLIC_URL: publicUrl,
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

function publishDiscovery(url) {
  if (lastPublishedUrl === url) return;
  let current = null;
  try { current = JSON.parse(fs.readFileSync(discoveryFile, "utf8")); } catch {}
  if (current && current.url === url && current.localUrl === localUrl) {
    lastPublishedUrl = url;
    return;
  }
  const content = `${JSON.stringify({ url, localUrl, updatedAt: new Date().toISOString() }, null, 2)}\n`;
  fs.writeFileSync(discoveryFile, content);
  lastPublishedUrl = url;
  if (process.env.MASHFORGE_AUTO_PUBLISH === "0") {
    log("Discovery file updated locally (auto publish disabled)");
    return;
  }
  const git = (...args) => spawnSync("git", args, { cwd: repoRoot, encoding: "utf8", windowsHide: true });
  const add = git("add", "public-server.json");
  const commit = git("commit", "-m", "Update shared server URL");
  const push = git("push", "origin", "main");
  log("Discovery published:", add.status, commit.status, push.status, (push.stderr || "").trim().slice(-200));
}

function backupDatabase() {
  try {
    if (!fs.existsSync(dbFile)) return;
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const target = path.join(backupDir, `mashforge-db-${stamp}.json`);
    fs.copyFileSync(dbFile, target);
    const backups = fs.readdirSync(backupDir).filter((name) => name.startsWith("mashforge-db-") && name.endsWith(".json")).sort();
    for (const old of backups.slice(0, Math.max(0, backups.length - 30))) {
      try { fs.rmSync(path.join(backupDir, old), { force: true }); } catch {}
    }
  } catch (err) {
    log("Backup error:", err && err.message ? err.message : String(err));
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
    if (!serverProc || serverPublicUrl !== tunnelUrl) {
      killTree(serverProc);
      serverProc = null;
      startServer(tunnelUrl);
    }
    publishDiscovery(tunnelUrl);
  } catch (err) {
    log("Host error:", err && err.message ? err.message : String(err));
  } finally {
    busy = false;
  }
}

process.on("SIGINT", () => { stopping = true; killTree(serverProc); killTree(tunnelProc); process.exit(0); });
process.on("SIGTERM", () => { stopping = true; killTree(serverProc); killTree(tunnelProc); process.exit(0); });

log("Starting MashForge shared host", { repoRoot, dataDir, port, cloudflared });
backupDatabase();
await ensureHost();
setInterval(() => { void ensureHost(); }, 5000);
setInterval(() => { backupDatabase(); }, 60000);
