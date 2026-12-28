import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "dist-server", "server.mjs");

if (!fs.existsSync(serverEntry)) {
  console.error("[mashforge-lan] Build first with: npm run build");
  process.exit(1);
}

const child = spawn(process.execPath, [serverEntry], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    MASHFORGE_HOST: process.env.MASHFORGE_HOST || "0.0.0.0",
    PORT: process.env.PORT || "8787",
  },
});

child.on("exit", (code) => process.exit(code ?? 0));
