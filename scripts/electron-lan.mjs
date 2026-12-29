import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron");

const child = spawn(electronPath, ["electron/main.cjs"], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    MASHFORGE_HOST: process.env.MASHFORGE_HOST || "0.0.0.0",
    ...(process.env.MASHFORGE_SERVER_URL ? {} : { MASHFORGE_LOCAL_ONLY: "1" }),
  },
});

child.on("exit", (code) => process.exit(code ?? 0));
