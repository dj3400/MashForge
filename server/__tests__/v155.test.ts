import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import { startServer } from "../index";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const START_OPTS = (dataDir: string) => ({
  port: 0,
  host: "127.0.0.1" as const,
  dataDir,
  seedDir: path.join(repoRoot, "server", "__tests__", "fixtures", "seed"),
  scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
  quiet: true,
});

test("upload commit survives immediate server restart (flush-on-commit regression)", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "mf-v155-"));
  const dataDir = path.join(dir, "data");
  let server = await startServer(START_OPTS(dataDir));
  try {
    const created = await fetch(`${server.url}/api/profiles`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Durable Tester", password: "testpass123" }),
    });
    const createdData: any = await created.json();
    assert.equal(created.status, 201, JSON.stringify(createdData));
    const token = createdData.sessionToken as string;
    const zip = new AdmZip();
    zip.addFile("pack.mcmeta", Buffer.from(JSON.stringify({ pack: { pack_format: 15, description: "x" } })));
    zip.addFile("assets/minecraft/lang/en_us.json", Buffer.from("{}"));
    const inspected = await fetch(`${server.url}/api/uploads/inspect`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream", "x-file-name": "durable.zip", "x-game-slug": "minecraft-java" },
      body: new Uint8Array(zip.toBuffer()),
    });
    const inspection = ((await inspected.json()) as any).inspection;
    assert.ok(inspection?.id, "inspection id");
    const committed = await fetch(`${server.url}/api/uploads/${inspection.id}/commit`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ gameSlug: "minecraft-java", name: "Durable Pack" }),
    });
    assert.equal(committed.status, 201, await committed.text());
    // No sleep: close immediately. flush-on-commit must have persisted already.
    await server.close();
    server = await startServer(START_OPTS(dataDir));
    const login = await fetch(`${server.url}/api/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle: createdData.profile.handle, password: "testpass123" }),
    });
    const loginData: any = await login.json();
    assert.equal(login.status, 200, JSON.stringify(loginData));
    const projects = await fetch(`${server.url}/api/projects`, { headers: { Authorization: `Bearer ${loginData.sessionToken}` } });
    const projectsData: any = await projects.json();
    const names = (projectsData.projects || []).map((p: any) => p.name);
    assert.ok(names.includes("Durable Pack"), `expected Durable Pack after restart, got ${JSON.stringify(names)}`);
  } finally {
    await server.close().catch(() => undefined);
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test("host-shutdown endpoint rejects non-loopback-style requests without token when token configured", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "mf-v155b-"));
  const prev = process.env.MASHFORGE_HOST_TOKEN;
  process.env.MASHFORGE_HOST_TOKEN = "secret-host-token";
  const server = await startServer(START_OPTS(path.join(dir, "data")));
  try {
    const denied = await fetch(`${server.url}/api/host-shutdown`, { method: "POST" });
    assert.equal(denied.status, 403);
  } finally {
    await server.close().catch(() => undefined);
    await fsp.rm(dir, { recursive: true, force: true });
    if (prev === undefined) delete process.env.MASHFORGE_HOST_TOKEN; else process.env.MASHFORGE_HOST_TOKEN = prev;
  }
});
