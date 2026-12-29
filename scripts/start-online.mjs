import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "dist-server", "server.mjs");
const isWin = process.platform === "win32";
const binName = isWin ? "cloudflared.exe" : "cloudflared";
const toolDir = path.join(os.homedir(), ".mashforge", "bin");
const toolPath = path.join(toolDir, binName);

if (!fs.existsSync(serverEntry)) {
  console.error("[mashforge-online] Build first with: npm run build");
  process.exit(1);
}

function findCloudflared() {
  const candidates = [
    process.env.MASHFORGE_CLOUDFLARED,
    process.env.CLOUDFLARED_PATH,
    path.join(root, "tools", binName),
    toolPath,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  const which = spawnSync(isWin ? "where" : "which", ["cloudflared"], { encoding: "utf8" });
  if (which.status === 0) {
    const found = which.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (found && fs.existsSync(found)) return found;
  }
  return null;
}

function cloudflaredAssetName() {
  const arch = process.arch === "arm64" ? "arm64" : "amd64";
  if (isWin) return "cloudflared-windows-amd64.exe";
  if (process.platform === "darwin") return `cloudflared-darwin-${arch}.tgz`;
  return `cloudflared-linux-${arch}`;
}

async function expectedCloudflaredDigest(assetName) {
  const override = (process.env.MASHFORGE_CLOUDFLARED_SHA256 || "").trim().toLowerCase().replace(/^sha256:/, "");
  if (override) return override;
  const res = await fetch("https://api.github.com/repos/cloudflare/cloudflared/releases/latest", {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "mashforge" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Could not verify cloudflared checksum (GitHub API HTTP ${res.status})`);
  const release = await res.json();
  const asset = Array.isArray(release.assets) ? release.assets.find((item) => item && item.name === assetName) : null;
  const digest = typeof asset?.digest === "string" ? asset.digest.toLowerCase().replace(/^sha256:/, "") : "";
  if (!/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error(`No SHA-256 digest published for ${assetName}; set MASHFORGE_CLOUDFLARED_SHA256 to verify a trusted binary`);
  }
  return digest;
}

async function verifyFileDigest(file, expected, label) {
  const actual = crypto.createHash("sha256").update(await fsp.readFile(file)).digest("hex");
  if (actual !== expected) {
    await fsp.rm(file, { force: true }).catch(() => undefined);
    throw new Error(`${label} checksum mismatch: expected ${expected}, got ${actual}`);
  }
}

async function downloadCloudflared() {
  const assetName = cloudflaredAssetName();
  const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${assetName}`;
  const expected = await expectedCloudflaredDigest(assetName);
  fs.mkdirSync(toolDir, { recursive: true });
  console.log(`[mashforge-online] Downloading cloudflared (${isWin ? "Windows" : process.platform})...`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
  if (url.endsWith(".tgz")) {
    const tgz = path.join(toolDir, "cloudflared.tgz");
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tgz));
    await verifyFileDigest(tgz, expected, "cloudflared archive");
    const tar = spawnSync("tar", ["-xzf", tgz, "-C", toolDir], { stdio: "inherit" });
    fs.rmSync(tgz, { force: true });
    if (tar.status !== 0) throw new Error("Failed to extract cloudflared");
  } else {
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(toolPath));
    await verifyFileDigest(toolPath, expected, "cloudflared binary");
    if (!isWin) fs.chmodSync(toolPath, 0o755);
  }
  if (!fs.existsSync(toolPath)) throw new Error("cloudflared download did not produce a binary");
  return toolPath;
}

function findFreePort(preferred) {
  return new Promise((resolve) => {
    const tryListen = (port, fallback) => {
      const srv = net.createServer();
      srv.once("error", () => {
        if (fallback) {
          const s2 = net.createServer();
          s2.once("error", () => resolve(0));
          s2.listen(0, "127.0.0.1", () => {
            const p = s2.address().port;
            s2.close(() => resolve(p));
          });
        } else {
          tryListen(0, false);
        }
      });
      srv.listen(port, "127.0.0.1", () => {
        const p = srv.address().port;
        srv.close(() => resolve(p));
      });
    };
    tryListen(preferred, true);
  });
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (isWin) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else child.kill("SIGTERM");
  } catch {
    /* ignore */
  }
}

async function waitForHealth(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

let serverChild = null;
let tunnelChild = null;
let stopping = false;

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  killTree(serverChild);
  killTree(tunnelChild);
  setTimeout(() => process.exit(code), 400);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

async function main() {
  let cloudflared = findCloudflared();
  if (!cloudflared) cloudflared = await downloadCloudflared();

  const preferredPort = Number(process.env.MASHFORGE_PORT || process.env.PORT || 8787);
  const port = await findFreePort(Number.isFinite(preferredPort) ? preferredPort : 8787);

  const tunnelToken = (process.env.MASHFORGE_TUNNEL_TOKEN || "").trim();
  const tunnelName = (process.env.MASHFORGE_TUNNEL_NAME || "").trim();
  const configuredPublicUrl = (process.env.MASHFORGE_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  const extraArgs = (process.env.MASHFORGE_CLOUDFLARED_ARGS || "").trim();
  const namedTunnel = Boolean(tunnelToken || tunnelName || extraArgs);
  let publicUrl;

  if (namedTunnel) {
    if (!configuredPublicUrl) {
      throw new Error(
        "Named tunnel mode requires MASHFORGE_PUBLIC_URL (your custom https:// domain). Set it to the hostname routed to this tunnel.",
      );
    }
    const args = tunnelToken
      ? ["tunnel", "run", "--token", tunnelToken]
      : tunnelName
        ? ["tunnel", "run", tunnelName]
        : ["tunnel", "run"];
    if (extraArgs) args.push(...extraArgs.split(/\s+/).filter(Boolean));
    console.log(`[mashforge-online] Starting persistent Cloudflare tunnel (${tunnelToken ? "token" : tunnelName || "config"})...`);
    tunnelChild = spawn(cloudflared, args, {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let logBuffer = "";
    tunnelChild.stdout.on("data", (chunk) => {
      logBuffer += chunk.toString();
    });
    tunnelChild.stderr.on("data", (chunk) => {
      logBuffer += chunk.toString();
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 2500);
      tunnelChild.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`cloudflared exited early (code ${code})\n${logBuffer.slice(-1200)}`));
      });
    });
    publicUrl = configuredPublicUrl;
  } else {
    console.log("[mashforge-online] Opening a public Cloudflare quick tunnel...");
    tunnelChild = spawn(cloudflared, ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let logBuffer = "";
    let foundUrl = false;
    publicUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for the Cloudflare quick tunnel URL")), 45000);
      const onData = (chunk) => {
        if (foundUrl) return;
        logBuffer += chunk.toString();
        if (logBuffer.length > 64 * 1024) logBuffer = logBuffer.slice(-16 * 1024);
        const match = logBuffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (match) {
          foundUrl = true;
          logBuffer = "";
          clearTimeout(timer);
          resolve(match[0]);
        }
      };
      tunnelChild.stdout.on("data", onData);
      tunnelChild.stderr.on("data", onData);
      tunnelChild.once("exit", (code) => {
        clearTimeout(timer);
        if (!foundUrl) reject(new Error(`cloudflared exited early (code ${code})\n${logBuffer.slice(-1200)}`));
      });
    });
  }

  tunnelChild.on("exit", (code) => {
    if (!stopping) {
      console.error(`[mashforge-online] cloudflared exited with code ${code}`);
      shutdown(code ?? 1);
    }
  });

  console.log(`[mashforge-online] Public URL: ${publicUrl}`);
  console.log("[mashforge-online] Starting MashForge backend...");
  serverChild = spawn(process.execPath, [serverEntry], {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      MASHFORGE_HOST: "127.0.0.1",
      PORT: String(port),
      MASHFORGE_PUBLIC_URL: publicUrl,
    },
  });

  serverChild.on("exit", (code) => {
    if (!stopping) {
      console.error(`[mashforge-online] Backend exited with code ${code}`);
      shutdown(code ?? 1);
    }
  });

  const healthy = await waitForHealth(port);
  if (!healthy) throw new Error("MashForge backend did not become healthy");

  console.log("");
  console.log("============================================================");
  console.log("  MashForge is live on the internet");
  console.log("============================================================");
  console.log(`  Public URL : ${publicUrl}`);
  console.log(`  Local URL  : http://127.0.0.1:${port}`);
  console.log("");
  console.log("  Share the public URL with the other player. Invite links");
  console.log("  inside lobbies automatically use this public HTTPS address,");
  console.log("  so voice chat, chat, lobbies, and the arena work across networks.");
  console.log("  It can take a few seconds for a new public URL to resolve.");
  console.log("");
  console.log("  Keep this window open while playing. Press Ctrl+C to stop.");
  console.log("  Only share the URL with people you trust — anyone with it can join.");
  console.log("============================================================");
  console.log("");
}

main().catch((err) => {
  console.error(`[mashforge-online] ${err instanceof Error ? err.message : String(err)}`);
  shutdown(1);
});
