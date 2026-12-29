import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron");

const children = [];
let shuttingDown = false;

function run(label, command, args, env = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: "inherit",
    windowsHide: false,
  });
  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    if (label === "electron") {
      shutdown(code ?? 0);
    } else if (code && code !== 0) {
      console.error(`[mashforge-dev] ${label} exited with code ${code}`);
    }
  });
  children.push({ label, child });
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) {
    if (!child.killed && child.exitCode === null && child.pid) {
      try {
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        /* ignore */
      }
    }
  }
  setTimeout(() => process.exit(code), 350);
}

async function waitFor(url, label, attempts = 80) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (res.ok) return true;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${label} at ${url}`);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

const tsxCli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
const viteCli = path.join(root, "node_modules", "vite", "bin", "vite.js");

run("server", process.execPath, [tsxCli, "server/index.ts"], { PORT: "8787" });
run("web", process.execPath, [viteCli, "--host", "127.0.0.1", "--port", "5180"]);

try {
  await Promise.all([
    waitFor("http://127.0.0.1:8787/api/health", "backend"),
    waitFor("http://127.0.0.1:5180/", "Vite dev server"),
  ]);
} catch (err) {
  console.error(`[mashforge-dev] ${err instanceof Error ? err.message : err}`);
  shutdown(1);
}

if (!shuttingDown) {
  run("electron", electronPath, ["electron/main.cjs"], {
    MASHFORGE_DEV: "1",
    VITE_DEV_URL: "http://127.0.0.1:5180",
  });
}
