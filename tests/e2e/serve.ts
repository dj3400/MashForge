import path from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "../../server/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const port = Number(process.env.PORT || 8799);
const dataDir = process.env.MASHFORGE_DATA_DIR || undefined;

const started = await startServer({
  port,
  dataDir,
  staticDir: path.join(repoRoot, "dist"),
});

console.log(`[mashforge-e2e] serving ${started.url} (static dist, data ${dataDir ?? "default"})`);

const shutdown = () => {
  void started.close().then(() => process.exit(0));
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
