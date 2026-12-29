import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsxCli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
const viteCli = path.join(root, "node_modules", "vite", "bin", "vite.js");

const children = [];
let shuttingDown = false;

function run(label, command, args, env = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: "inherit",
    windowsHide: false,
  });
  child.on("exit", (code) => {
    if (shuttingDown) return;
    if (code && code !== 0) console.error(`[mashforge-lan] ${label} exited with code ${code}`);
  });
  children.push(child);
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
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

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

run("server", process.execPath, [tsxCli, "server/index.ts"], {
  MASHFORGE_HOST: process.env.MASHFORGE_HOST || "0.0.0.0",
  PORT: process.env.PORT || "8787",
});
run("web", process.execPath, [viteCli, "--host", "0.0.0.0", "--port", "5180"]);
