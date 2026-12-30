process.env.MASHFORGE_DEMO_BOTS = "1";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import type { AgentRun, ModProject, Profile } from "../../shared/types";
import { AGENT_DEFINITIONS, detectKnownAgents, resolveBatchShim } from "../agents/registry";
import { startServer, type StartedServer } from "../index";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let server: StartedServer;
let tempDir: string;
let baseUrl: string;
let profile: Profile;
let project: ModProject;
let mockServer: http.Server;
let mockUrl = "";
let capyReturnZip: Buffer;
let capyThreadCounter = 0;
let capyInterrupts = 0;
let capyHangNextThread = false;
const capyRequests: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
const capyHangingThreads = new Set<string>();
const sessionTokens = new Map<string, string>();

function authHeader(profileId: string): string {
  const token = sessionTokens.get(profileId);
  return `Bearer ${token ?? `invalid-${profileId}`}`;
}

async function api<T = any>(
  method: string,
  route: string,
  opts: { profileId?: string | null; body?: unknown; headers?: Record<string, string>; rawBody?: Buffer } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.profileId) headers.Authorization = authHeader(opts.profileId);
  let body: BodyInit | undefined;
  if (opts.rawBody) {
    body = opts.rawBody as unknown as BodyInit;
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(baseUrl + route, { method, headers, body });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: res.status, data: data as T };
}

async function waitForRun(runId: string, timeoutMs = 15_000): Promise<AgentRun> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await api("GET", `/api/ai/runs/${runId}`, { profileId: profile.id });
    assert.equal(res.status, 200);
    const run = res.data.run as AgentRun;
    if (run.status !== "queued" && run.status !== "running") return run;
    await sleep(100);
  }
  throw new Error(`Run ${runId} did not finish in time`);
}

async function createCapyAgent(env: Record<string, string>, name = "Capy Test", model?: string): Promise<any> {
  const created = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: { kind: "capy", name, model, env },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const agent = created.data.agent;
  const approved = await api("POST", `/api/agents/${agent.id}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: true },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  return agent;
}

async function createProject(name: string): Promise<ModProject> {
  const res = await api("POST", "/api/projects", {
    profileId: profile.id,
    body: { name, gameSlug: "minecraft-java", description: `${name} description` },
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.project as ModProject;
}

async function putFile(projectId: string, filePath: string, content: string): Promise<ModProject> {
  const res = await api("PUT", `/api/projects/${projectId}/files`, {
    profileId: profile.id,
    body: { path: filePath, content },
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.project as ModProject;
}

type CapyJson = (status: number, payload: unknown) => void;

const capyMock = {
  models: null as null | ((res: http.ServerResponse, json: CapyJson) => void),
  threadCreate: null as null | ((body: any, res: http.ServerResponse, json: CapyJson) => void),
  threadStatus: null as null | ((id: string) => string),
  stream: null as null | ((id: string, req: http.IncomingMessage, res: http.ServerResponse, query: URLSearchParams) => void | Promise<void>),
  messages: null as null | ((id: string, query: URLSearchParams, json: CapyJson) => void),
  attachments: null as null | ((id: string, query: URLSearchParams, json: CapyJson) => void),
  download: null as null | ((fileId: string, res: http.ServerResponse, json: CapyJson) => void),
  uploadPutStatus: 200,
  returnZip: null as Buffer | null,
  streamHook: null as null | (() => Promise<void> | void),
  streamRequests: [] as { id: string; headers: http.IncomingHttpHeaders; url: string }[],
  threadCreateBodies: [] as any[],
};

function resetCapyMock() {
  capyMock.models = null;
  capyMock.threadCreate = null;
  capyMock.threadStatus = null;
  capyMock.stream = null;
  capyMock.messages = null;
  capyMock.attachments = null;
  capyMock.download = null;
  capyMock.uploadPutStatus = 200;
  capyMock.returnZip = null;
  capyMock.streamHook = null;
  capyMock.streamRequests = [];
  capyMock.threadCreateBodies = [];
  capyRequests.length = 0;
  capyThreadCounter = 0;
  capyInterrupts = 0;
  capyHangNextThread = false;
  capyHangingThreads.clear();
}

function zipOf(files: Record<string, string | Buffer>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8"));
  }
  return zip.toBuffer();
}

function buildReturnZip(): Buffer {
  return zipOf({
    "project/package/capy-note.txt": "Added by Capy mock run.\n",
    "AGENT-REPORT.md": "# Agent report\n\nAdded `package/capy-note.txt` for the MashForge Capy API test.\n",
  });
}

function startMockCapyServer(): Promise<void> {
  return new Promise((resolve) => {
    mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", async () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const url = req.url || "/";
        const method = req.method || "GET";
        capyRequests.push({ method, url, headers: req.headers, body });
        const parsed = new URL(url, mockUrl || "http://127.0.0.1");
        const pathname = parsed.pathname;
        const query = parsed.searchParams;
        const json: CapyJson = (status, payload) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(payload));
        };
        try {
          if (method === "GET" && pathname === "/models") {
            if (capyMock.models) {
              capyMock.models(res, json);
              return;
            }
            json(200, { items: [{ id: "mock-model" }], default: { modelId: "mock-model" } });
            return;
          }
          if (method === "POST" && pathname === "/files") {
            json(200, { targets: [{ fileId: "file-1", url: `${mockUrl}/upload/file-1`, expiresAt: new Date(Date.now() + 60_000).toISOString() }] });
            return;
          }
          if (method === "PUT" && pathname.startsWith("/upload/")) {
            res.writeHead(capyMock.uploadPutStatus);
            res.end();
            return;
          }
          if (method === "POST" && pathname === "/threads") {
            let parsedBody: any = null;
            try {
              parsedBody = JSON.parse(body);
            } catch {
              parsedBody = null;
            }
            capyMock.threadCreateBodies.push(parsedBody);
            if (capyMock.threadCreate) {
              capyMock.threadCreate(parsedBody, res, json);
              return;
            }
            capyThreadCounter += 1;
            const id = `thread-${capyThreadCounter}`;
            if (capyHangNextThread) {
              capyHangNextThread = false;
              capyHangingThreads.add(id);
            }
            json(200, { id, status: "working" });
            return;
          }
          const messageMatch = pathname.match(/^\/threads\/([^/]+)\/message$/);
          if (method === "POST" && messageMatch) {
            json(200, { id: "msg-1", deduped: false });
            return;
          }
          const interruptMatch = pathname.match(/^\/threads\/([^/]+)\/interrupt$/);
          if (method === "POST" && interruptMatch) {
            capyInterrupts += 1;
            capyHangingThreads.delete(interruptMatch[1]);
            json(200, { id: "interrupt-1", deduped: false });
            return;
          }
          const streamMatch = pathname.match(/^\/threads\/([^/]+)\/stream$/);
          if (method === "GET" && streamMatch) {
            const id = streamMatch[1];
            capyMock.streamRequests.push({ id, headers: req.headers, url });
            if (capyMock.stream) {
              await capyMock.stream(id, req, res, query);
              return;
            }
            res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
            res.write(`event: status\ndata: ${JSON.stringify({ threadId: id, status: "working" })}\n\n`);
            if (capyHangingThreads.has(id)) return;
            if (capyMock.streamHook) await capyMock.streamHook();
            res.write(`event: tool_call\ndata: ${JSON.stringify({ callId: "call-1", name: "bash", text: "Running tests" })}\n\n`);
            res.write(`event: assistant\ndata: ${JSON.stringify({ callId: "call-2", text: "Capy mock completed the task." })}\n\n`);
            res.write(`event: transcript\ndata: ${JSON.stringify({ id: "m-1", source: "assistant", text: "Capy mock completed the task." })}\n\n`);
            res.write(`event: status\ndata: ${JSON.stringify({ threadId: id, status: "idle" })}\n\n`);
            res.write("event: done\ndata: {}\n\n");
            res.end();
            return;
          }
          const messagesMatch = pathname.match(/^\/threads\/([^/]+)\/messages$/);
          if (method === "GET" && messagesMatch) {
            if (capyMock.messages) {
              capyMock.messages(messagesMatch[1], query, json);
              return;
            }
            json(200, { items: [{ id: "m-1", source: "assistant", text: "Capy mock completed the task." }], cursor: null, beforeCursor: null });
            return;
          }
          const attachmentsMatch = pathname.match(/^\/threads\/([^/]+)\/attachments$/);
          if (method === "GET" && attachmentsMatch) {
            if (capyMock.attachments) {
              capyMock.attachments(attachmentsMatch[1], query, json);
              return;
            }
            const zip = capyMock.returnZip || capyReturnZip;
            json(200, {
              items: [
                {
                  id: "att-1",
                  name: "mashforge-return.zip",
                  mediaType: "application/zip",
                  sizeBytes: zip.length,
                  messageId: "m-1",
                  source: "assistant",
                  createdAt: new Date().toISOString(),
                },
              ],
              cursor: null,
              beforeCursor: null,
            });
            return;
          }
          const downloadMatch = pathname.match(/^\/threads\/([^/]+)\/attachments\/([^/]+)\/download$/);
          if (method === "GET" && downloadMatch) {
            if (capyMock.download) {
              capyMock.download(downloadMatch[2], res, json);
              return;
            }
            json(200, { url: `${mockUrl}/download/${downloadMatch[2]}`, expiresAt: new Date(Date.now() + 60_000).toISOString() });
            return;
          }
          const downloadFileMatch = pathname.match(/^\/download\/([^/]+)$/);
          if (method === "GET" && downloadFileMatch) {
            const zip = capyMock.returnZip || capyReturnZip;
            res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": String(zip.length) });
            res.end(zip);
            return;
          }
          const threadMatch = pathname.match(/^\/threads\/([^/]+)$/);
          if (method === "GET" && threadMatch) {
            const status = capyMock.threadStatus ? capyMock.threadStatus(threadMatch[1]) : capyHangingThreads.has(threadMatch[1]) ? "working" : "idle";
            json(200, { id: threadMatch[1], status });
            return;
          }
          json(404, { _tag: "capy/NotFound", message: `Unhandled mock route ${method} ${url}` });
        } catch (err) {
          if (!res.headersSent) json(500, { _tag: "capy/Internal", message: err instanceof Error ? err.message : String(err) });
          else res.end();
        }
      });
    });
    mockServer.listen(0, "127.0.0.1", () => {
      const address = mockServer.address();
      if (!address || typeof address === "string") throw new Error("Mock server did not bind");
      mockUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
}

before(async () => {
  tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "mashforge-v141-test-"));
  capyReturnZip = buildReturnZip();
  await startMockCapyServer();
  server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: path.join(tempDir, "data"),
    seedDir: path.join(process.env.MASHFORGE_TEST_SEED_DIR || path.join(repoRoot, "server", "__tests__", "fixtures", "seed")),
    scanRoots: { steam: [], epic: [], gog: [], riot: [], xbox: [] }, env: { ...process.env, EPIC_STATE_DIR: "", LOCALAPPDATA: "" },
    quiet: true,
  });
  baseUrl = server.url;
  const created = await api("POST", "/api/profiles", { body: { name: "Provider Tester", handle: "provider_tester", password: "provider-pass-1" } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  profile = created.data.profile as Profile;
  sessionTokens.set(profile.id, created.data.sessionToken as string);

  const zip = new AdmZip();
  zip.addFile("pack.mcmeta", Buffer.from(JSON.stringify({ pack: { pack_format: 15, description: "Provider test pack" } }), "utf8"));
  zip.addFile("assets/minecraft/lang/en_us.json", Buffer.from(JSON.stringify({ "item.minecraft.diamond": "Provider Crystal" }), "utf8"));
  const inspected = await api("POST", "/api/uploads/inspect", {
    profileId: profile.id,
    rawBody: zip.toBuffer(),
    headers: {
      "Content-Type": "application/octet-stream",
      "x-file-name": encodeURIComponent("ProviderTest.zip"),
      "x-game-slug": "minecraft-java",
    },
  });
  assert.equal(inspected.status, 201, JSON.stringify(inspected.data));
  const committed = await api("POST", `/api/uploads/${inspected.data.inspection.id}/commit`, {
    profileId: profile.id,
    body: { gameSlug: "minecraft-java", adapterId: "minecraft-resourcepack", name: "Provider Test Pack", installRoot: "resourcepacks" },
  });
  assert.equal(committed.status, 201, JSON.stringify(committed.data));
  project = committed.data.project as ModProject;
});

beforeEach(() => {
  resetCapyMock();
});

after(async () => {
  if (mockServer) {
    mockServer.closeAllConnections?.();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
  if (server) await server.close();
  if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
});

test("provider registry prioritizes Capy, DeepAI Code, FreeCode, and Freebuff with honest integrations", async () => {
  const firstFour = AGENT_DEFINITIONS.slice(0, 4);
  assert.deepEqual(firstFour.map((item) => item.kind), ["capy", "deepai-code", "freecode", "freebuff"]);
  assert.deepEqual(firstFour.map((item) => item.priority), [1, 2, 3, 4]);
  assert.deepEqual(firstFour.map((item) => item.integration), ["api", "cli", "desktop", "cli-interactive"]);
  assert.equal(firstFour[0].headless, true);
  assert.equal(firstFour[1].headless, true);
  assert.equal(firstFour[2].headless, false);
  assert.equal(firstFour[3].headless, false);
  assert.ok(firstFour[0].notes.some((note) => note.includes("official Capy API")));
  assert.ok(firstFour[1].notes.some((note) => note.includes("DeepAI Code CLI")));
  assert.ok(firstFour[2].notes.some((note) => note.includes("Copy to Agent")));
  assert.ok(firstFour[3].notes.some((note) => note.includes("interactive-only")));

  const detected = await detectKnownAgents();
  const byKind = new Map(detected.map((item) => [item.kind, item]));
  assert.equal(byKind.get("capy")?.priority, 1);
  assert.equal(byKind.get("capy")?.integration, "api");
  assert.equal(byKind.get("capy")?.providerStatus, "BLOCKED");
  assert.equal(byKind.get("deepai-code")?.priority, 2);
  assert.equal(byKind.get("freecode")?.integration, "desktop");
  assert.ok(["CONNECTED", "BLOCKED"].includes(byKind.get("freecode")?.providerStatus || ""));
  assert.equal(byKind.get("freebuff")?.integration, "cli-interactive");
  assert.ok(["CONNECTED", "BLOCKED"].includes(byKind.get("freebuff")?.providerStatus || ""));
});

test("batch shim resolution supports Electron apps whose CLI script lives inside an asar archive", async () => {
  const shimDir = path.join(tempDir, "asar-shim");
  await fsp.mkdir(shimDir, { recursive: true });
  const exe = path.join(shimDir, "Fake Electron App.exe");
  const script = path.join(shimDir, "resources", "server.asar", "apps", "server", "dist", "bin.mjs");
  const cmd = path.join(shimDir, "fake.cmd");
  await fsp.writeFile(exe, "fake electron executable", "utf8");
  await fsp.writeFile(cmd, `@echo off\r\n"${exe}" "${script}" %*\r\n`, "utf8");
  const shim = resolveBatchShim(cmd);
  assert.ok(shim, "asar-backed batch shim should resolve");
  assert.equal(shim.executable, exe);
  assert.deepEqual(shim.argsPrefix, [script]);
});

test("Capy without an API key is blocked honestly and cannot run", async () => {
  const created = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: { kind: "capy", name: "Capy (no key)" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const agent = created.data.agent;
  assert.equal(agent.integration, "api");
  assert.equal(agent.providerStatus, "BLOCKED");
  assert.equal(agent.executable, "");

  const approved = await api("POST", `/api/agents/${agent.id}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: true },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const tested = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(tested.status, 200);
  assert.equal(tested.data.ok, false);
  assert.equal(tested.data.providerStatus, "BLOCKED");
  assert.match(tested.data.message, /CAPY_API_KEY/);

  const started = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Should not run without a key", agentId: agent.id },
  });
  assert.equal(started.status, 400);
  assert.equal(started.data.error.code, "CAPY_API_KEY_MISSING");
});

test("Capy official API integration tests, runs, imports, rolls back, and enforces acceptance evidence", async () => {
  const created = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: {
      kind: "capy",
      name: "Capy Mock API",
      model: "mock-model",
      env: { CAPY_API_KEY: "test-capy-key", CAPY_BASE_URL: mockUrl, CAPY_PROJECT_ID: "mock-project" },
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const agent = created.data.agent;
  assert.equal(agent.integration, "api");
  assert.equal(agent.env.CAPY_API_KEY, "***");
  assert.equal(agent.providerStatus, "BLOCKED");

  const approved = await api("POST", `/api/agents/${agent.id}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: true },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));

  const tested = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(tested.status, 200);
  assert.equal(tested.data.ok, true, tested.data.message);
  assert.deepEqual(tested.data.models, ["mock-model"]);
  assert.equal(tested.data.defaultModel, "mock-model");
  assert.equal(tested.data.providerStatus, "CONNECTED");

  const mockEvidence = await api("POST", `/api/agents/${agent.id}/acceptance`, {
    profileId: profile.id,
    body: { status: "ACCEPTED", evidence: ["mock API run"] },
  });
  assert.equal(mockEvidence.status, 400);
  assert.equal(mockEvidence.data.error.code, "ACCEPTANCE_REQUIRES_REAL_EVIDENCE");
  const embeddedMockEvidence = await api("POST", `/api/agents/${agent.id}/acceptance`, {
    profileId: profile.id,
    body: { status: "ACCEPTED", evidence: ["test mock API run"] },
  });
  assert.equal(embeddedMockEvidence.status, 400);
  assert.equal(embeddedMockEvidence.data.error.code, "ACCEPTANCE_REQUIRES_REAL_EVIDENCE");
  const noEvidence = await api("POST", `/api/agents/${agent.id}/acceptance`, {
    profileId: profile.id,
    body: { status: "ACCEPTED", evidence: [] },
  });
  assert.equal(noEvidence.status, 400);
  assert.equal(noEvidence.data.error.code, "ACCEPTANCE_REQUIRES_EVIDENCE");
  const functional = await api("POST", `/api/agents/${agent.id}/acceptance`, {
    profileId: profile.id,
    body: { status: "FUNCTIONAL", evidence: ["mock API test run"], notes: "Unit test only; not real acceptance evidence." },
  });
  assert.equal(functional.status, 200);
  assert.equal(functional.data.agent.providerStatus, "FUNCTIONAL");

  const beforeCount = capyRequests.length;
  const started = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Add a Capy note file", agentId: agent.id },
  });
  assert.equal(started.status, 202, JSON.stringify(started.data));
  const run = await waitForRun(started.data.run.id);
  assert.equal(run.status, "completed", run.error || "Capy run should complete");
  assert.equal(run.agentKind, "capy");
  assert.ok(run.filesChanged.includes("package/capy-note.txt"), JSON.stringify(run.filesChanged));
  assert.match(run.summary || "", /Capy mock completed the task/);
  assert.equal(run.reviewStatus, "pending");

  const newRequests = capyRequests.slice(beforeCount);
  const createThread = newRequests.find((item) => item.method === "POST" && item.url === "/threads");
  assert.ok(createThread, "Capy run must create a thread");
  assert.equal(createThread.headers.authorization, "Bearer test-capy-key");
  const createBody = JSON.parse(createThread.body);
  assert.equal(createBody.files, undefined, "Capy create-thread schema has no files field");
  assert.equal(createBody.model.modelId, "mock-model");
  assert.equal(createBody.projectId, "mock-project");
  const sendMessage = newRequests.find((item) => item.method === "POST" && /\/threads\/[^/]+\/message$/.test(item.url));
  assert.ok(sendMessage, "Capy run must send the task package as a message attachment");
  const sendBody = JSON.parse(sendMessage.body);
  assert.equal(sendBody.files[0].fileId, "file-1");
  assert.equal(sendBody.files[0].name, "mashforge-task.zip");
  assert.equal(sendBody.delivery, "interrupt");
  assert.equal(typeof sendBody.clientKey, "string");
  assert.ok(newRequests.some((item) => item.method === "PUT" && item.url === "/upload/file-1"));
  assert.ok(newRequests.some((item) => item.method === "GET" && /\/attachments\/att-1\/download$/.test(item.url)));

  const output = await api("GET", `/api/projects/${project.id}/files?path=package/capy-note.txt`, { profileId: profile.id });
  assert.equal(output.status, 200);
  assert.match(output.data.content, /Added by Capy mock run/);

  const rejected = await api("POST", `/api/ai/runs/${run.id}/review`, { profileId: profile.id, body: { action: "reject" } });
  assert.equal(rejected.status, 200);
  const afterReject = await api("GET", `/api/projects/${project.id}/files?path=package/capy-note.txt`, { profileId: profile.id });
  assert.equal(afterReject.status, 404, "Rejecting a Capy run must roll back the imported file");

  const second = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Add the Capy note again", agentId: agent.id },
  });
  assert.equal(second.status, 202);
  const secondRun = await waitForRun(second.data.run.id);
  assert.equal(secondRun.status, "completed", secondRun.error || "second Capy run should complete");
  const accepted = await api("POST", `/api/ai/runs/${secondRun.id}/review`, { profileId: profile.id, body: { action: "accept" } });
  assert.equal(accepted.status, 200);
  const afterAccept = await api("GET", `/api/projects/${project.id}/files?path=package/capy-note.txt`, { profileId: profile.id });
  assert.equal(afterAccept.status, 200);
});

test("Capy cancellation interrupts the thread and marks the run cancelled", async () => {
  const created = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: {
      kind: "capy",
      name: "Capy Cancel API",
      env: { CAPY_API_KEY: "test-capy-key", CAPY_BASE_URL: mockUrl },
    },
  });
  assert.equal(created.status, 201);
  const agent = created.data.agent;
  await api("POST", `/api/agents/${agent.id}/approve`, { profileId: profile.id, body: { fileAccess: true, shell: true } });
  capyHangNextThread = true;
  const started = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Hang until cancelled", agentId: agent.id },
  });
  assert.equal(started.status, 202);
  const runId = started.data.run.id;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && !capyHangingThreads.size) await sleep(50);
  assert.ok(capyHangingThreads.size > 0, "mock Capy thread should be hanging");
  const interruptsBefore = capyInterrupts;
  const cancelled = await api("POST", `/api/ai/runs/${runId}/cancel`, { profileId: profile.id });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.run.status, "cancelled");
  const afterDeadline = Date.now() + 5_000;
  while (Date.now() < afterDeadline && capyInterrupts === interruptsBefore) await sleep(50);
  assert.ok(capyInterrupts > interruptsBefore, "cancelling a Capy run must call the thread interrupt endpoint");
  const finalRun = await waitForRun(runId);
  assert.equal(finalRun.status, "cancelled");
});

test("Capy authentication, rate-limit, malformed model, and network failures are reported honestly and redact credentials", async () => {
  const secret = "super-secret-capy-key-123";
  const agent = await createCapyAgent({ CAPY_API_KEY: secret, CAPY_BASE_URL: mockUrl }, "Capy Auth Failure");
  capyMock.models = (_res, json) => json(401, { _tag: "capy/Unauthorized", message: `Invalid key ${secret}` });
  const unauthorized = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(unauthorized.status, 200);
  assert.equal(unauthorized.data.ok, false);
  assert.equal(unauthorized.data.providerStatus, "BLOCKED");
  assert.match(unauthorized.data.message, /401 capy\/Unauthorized/);
  assert.match(unauthorized.data.message, /\*\*\*/);
  assert.ok(!String(unauthorized.data.message).includes(secret));

  capyMock.models = (res) => {
    res.writeHead(429, { "Content-Type": "application/json", "retry-after": "5" });
    res.end(JSON.stringify({ _tag: "capy/RateLimited", retryAfterSeconds: 5 }));
  };
  const limited = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(limited.data.ok, false);
  assert.match(limited.data.message, /429 capy\/RateLimited/);
  assert.match(limited.data.message, /retry after 5s/);

  capyMock.models = (_res, json) => json(200, { items: "not-an-array" });
  const malformed = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(malformed.data.ok, false);
  assert.match(malformed.data.message, /invalid response/);

  capyMock.models = (res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("not json");
  };
  const nonJson = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(nonJson.data.ok, false);
  assert.match(nonJson.data.message, /invalid response/);

  const offline = await createCapyAgent({ CAPY_API_KEY: secret, CAPY_BASE_URL: "http://127.0.0.1:1" }, "Capy Offline");
  const network = await api("POST", `/api/agents/${offline.id}/test`, { profileId: profile.id });
  assert.equal(network.data.ok, false);
  assert.match(network.data.message, /request failed/);
  assert.ok(!String(network.data.message).includes(secret));

  capyMock.models = null;
  capyMock.threadCreate = (_body, _res, json) => json(401, { _tag: "capy/Unauthorized", message: `Invalid key ${secret}` });
  const runProject = await createProject("Capy Auth Run");
  const started = await api("POST", `/api/projects/${runProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Auth failure run", agentId: agent.id },
  });
  assert.equal(started.status, 202);
  const failed = await waitForRun(started.data.run.id);
  assert.equal(failed.status, "failed");
  assert.match(failed.error || "", /401 capy\/Unauthorized/);
  assert.match(failed.error || "", /\*\*\*/);
  assert.ok(!String(failed.error).includes(secret));

  const maskedCreate = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: { kind: "capy", name: "Capy Masked Placeholder", env: { CAPY_API_KEY: "***", CAPY_BASE_URL: mockUrl } },
  });
  assert.equal(maskedCreate.status, 201);
  assert.equal(maskedCreate.data.agent.env.CAPY_API_KEY, undefined);
  await api("POST", `/api/agents/${maskedCreate.data.agent.id}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: true },
  });
  const maskedTest = await api("POST", `/api/agents/${maskedCreate.data.agent.id}/test`, { profileId: profile.id });
  assert.equal(maskedTest.data.ok, false);
  assert.match(maskedTest.data.message, /CAPY_API_KEY/);
});

test("Capy stream handles CRLF frames, comments, retry hints, and Last-Event-ID reconnects", async () => {
  const streamProject = await createProject("Capy Stream Reconnect");
  const agent = await createCapyAgent({ CAPY_API_KEY: "stream-key", CAPY_BASE_URL: mockUrl }, "Capy Stream Reconnect");
  capyMock.threadStatus = () => (capyMock.streamRequests.length < 2 ? "working" : "idle");
  capyMock.messages = (_id, _query, json) =>
    json(200, { items: [{ id: "m-2", source: "assistant", text: "Final reply" }], cursor: null, beforeCursor: null });
  capyMock.stream = (id, req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    const lastId = req.headers["last-event-id"];
    if (!lastId) {
      res.write(": keepalive\r\n\r\n");
      res.write("retry: 10\r\n\r\n");
      res.write(`event: status\r\ndata: ${JSON.stringify({ threadId: id, status: "working" })}\r\n\r\n`);
      res.write(`id: evt-1\r\nevent: transcript\r\ndata: ${JSON.stringify({ id: "m-1", source: "assistant", text: "First transcript" })}\r\n\r\n`);
      res.end();
      return;
    }
    res.write(`event: assistant\r\ndata: ${JSON.stringify({ callId: "c1", text: "Final " })}\r\n\r\n`);
    res.write(`event: assistant\r\ndata: ${JSON.stringify({ callId: "c1", text: "reply" })}\r\n\r\n`);
    res.write(`id: evt-2\r\nevent: transcript\r\ndata: ${JSON.stringify({ id: "m-2", source: "assistant", text: "Final reply" })}\r\n\r\n`);
    res.write("event: done\r\ndata: {}\r\n\r\n");
    res.end();
  };
  const started = await api("POST", `/api/projects/${streamProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Reconnect stream", agentId: agent.id },
  });
  assert.equal(started.status, 202);
  const run = await waitForRun(started.data.run.id);
  assert.equal(run.status, "completed", run.error || "Capy reconnect run should complete");
  assert.equal(run.summary, "Final reply");
  assert.equal(capyMock.streamRequests.length, 2);
  assert.equal(capyMock.streamRequests[0].headers["last-event-id"], undefined);
  assert.equal(capyMock.streamRequests[1].headers["last-event-id"], "evt-1");
  assert.ok(run.steps.some((step) => step.title === "Capy reply" && step.detail === "Final "));
});

test("Capy stream errors, malformed thread responses, upload failures, and download failures fail cleanly", async () => {
  const secret = "stream-secret-key-456";
  const agent = await createCapyAgent({ CAPY_API_KEY: secret, CAPY_BASE_URL: mockUrl }, "Capy Stream Failure");
  const failureProject = await createProject("Capy Stream Failure");
  const startRun = async () => {
    const started = await api("POST", `/api/projects/${failureProject.id}/agent/runs`, {
      profileId: profile.id,
      body: { prompt: "Failure case", agentId: agent.id },
    });
    assert.equal(started.status, 202);
    return waitForRun(started.data.run.id);
  };
  capyMock.stream = (_id, _req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`event: error\ndata: ${JSON.stringify({ code: "unauthorized", message: `Invalid key ${secret}` })}\n\n`);
    res.end();
  };
  const streamError = await startRun();
  assert.equal(streamError.status, "failed");
  assert.match(streamError.error || "", /Capy stream error \(unauthorized\)/);
  assert.match(streamError.error || "", /\*\*\*/);
  assert.ok(!String(streamError.error).includes(secret));

  capyMock.stream = (_id, _req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ _tag: "capy/Unauthorized", message: `Invalid key ${secret}` }));
  };
  const streamHttp = await startRun();
  assert.equal(streamHttp.status, "failed");
  assert.match(streamHttp.error || "", /401 capy\/Unauthorized/);
  assert.ok(!String(streamHttp.error).includes(secret));

  capyMock.stream = null;
  capyMock.threadCreate = (_body, _res, json) => json(200, {});
  const malformedThread = await startRun();
  assert.equal(malformedThread.status, "failed");
  assert.match(malformedThread.error || "", /did not return a thread id/);

  capyMock.threadCreate = null;
  capyMock.uploadPutStatus = 500;
  const uploadFailure = await startRun();
  assert.equal(uploadFailure.status, "failed");
  assert.match(uploadFailure.error || "", /Capy file upload failed \(500\)/);

  capyMock.uploadPutStatus = 200;
  capyMock.download = (_fileId, _res, json) => json(404, { _tag: "capy/NotFound", message: "Attachment not found" });
  const downloadFailure = await startRun();
  assert.equal(downloadFailure.status, "failed");
  assert.match(downloadFailure.error || "", /capy\/NotFound/);

  capyMock.download = null;
  capyMock.threadStatus = () => "failed";
  const failedThread = await startRun();
  assert.equal(failedThread.status, "failed");
  assert.match(failedThread.error || "", /Capy thread failed/);

  capyMock.threadStatus = () => "waiting";
  const waitingThread = await startRun();
  assert.equal(waitingThread.status, "failed");
  assert.match(waitingThread.error || "", /waiting for input/);

  capyMock.threadStatus = () => "archived";
  const archivedThread = await startRun();
  assert.equal(archivedThread.status, "failed");
  assert.match(archivedThread.error || "", /archived before completion/);

  capyMock.threadStatus = () => "mystery";
  const unknownThread = await startRun();
  assert.equal(unknownThread.status, "failed");
  assert.match(unknownThread.error || "", /unknown status/);

  capyMock.threadStatus = () => "working";
  capyMock.stream = (_id, _req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("retry: 1\n\n");
    res.end();
  };
  const exhausted = await startRun();
  assert.equal(exhausted.status, "failed");
  assert.match(exhausted.error || "", /did not finish after reconnecting/);
});

test("Capy paginates messages and attachments and prefers mashforge-return.zip", async () => {
  const pagedProject = await createProject("Capy Pagination");
  const agent = await createCapyAgent({ CAPY_API_KEY: "paging-key", CAPY_BASE_URL: mockUrl }, "Capy Pagination");
  capyMock.messages = (_id, query, json) => {
    if (!query.get("after")) {
      json(200, { items: [{ id: "m-old", source: "assistant", text: "Old reply" }], cursor: "msg-cursor-1", beforeCursor: null });
    } else {
      json(200, { items: [{ id: "m-final", source: "assistant", text: "Final assistant reply" }], cursor: null, beforeCursor: null });
    }
  };
  capyMock.attachments = (_id, query, json) => {
    if (!query.get("after")) {
      json(200, {
        items: [
          {
            id: "att-other",
            name: "other.zip",
            mediaType: "application/zip",
            sizeBytes: 10,
            messageId: "m-old",
            source: "assistant",
            createdAt: new Date().toISOString(),
          },
        ],
        cursor: "att-cursor-1",
        beforeCursor: null,
      });
    } else {
      json(200, {
        items: [
          {
            id: "att-2",
            name: "mashforge-return.zip",
            mediaType: "application/zip",
            sizeBytes: capyReturnZip.length,
            messageId: "m-final",
            source: "assistant",
            createdAt: new Date().toISOString(),
          },
        ],
        cursor: null,
        beforeCursor: null,
      });
    }
  };
  const started = await api("POST", `/api/projects/${pagedProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Paginated result", agentId: agent.id },
  });
  assert.equal(started.status, 202);
  const run = await waitForRun(started.data.run.id);
  assert.equal(run.status, "completed", run.error || "Capy paginated run should complete");
  assert.equal(run.summary, "Final assistant reply");
  assert.ok(run.filesChanged.includes("package/capy-note.txt"), JSON.stringify(run.filesChanged));
  assert.ok(capyRequests.some((item) => item.method === "GET" && /\/messages\?limit=200$/.test(item.url)));
  assert.ok(capyRequests.some((item) => item.method === "GET" && /\/messages\?limit=200&after=msg-cursor-1$/.test(item.url)));
  assert.ok(capyRequests.some((item) => item.method === "GET" && /\/attachments\?limit=200$/.test(item.url)));
  assert.ok(capyRequests.some((item) => item.method === "GET" && /\/attachments\?limit=200&after=att-cursor-1$/.test(item.url)));
  assert.ok(capyRequests.some((item) => item.method === "GET" && /\/attachments\/att-2\/download$/.test(item.url)));
  assert.ok(!capyRequests.some((item) => item.method === "GET" && /\/attachments\/att-other\/download$/.test(item.url)));
});

test("Capy device mode creates a linked workspace thread without uploading a package and records workspace changes", async () => {
  const deviceProject = await createProject("Capy Device Mode");
  const agent = await createCapyAgent(
    { CAPY_API_KEY: "device-key", CAPY_BASE_URL: mockUrl, CAPY_DEVICE_ID: "device-1" },
    "Capy Device",
  );
  capyMock.streamHook = async () => {
    await fsp.mkdir(path.join(deviceProject.dir, "package"), { recursive: true });
    await fsp.writeFile(path.join(deviceProject.dir, "package", "capy-device-note.txt"), "Written by Capy device mock.\n", "utf8");
  };
  const started = await api("POST", `/api/projects/${deviceProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Write a device note", agentId: agent.id },
  });
  assert.equal(started.status, 202);
  const run = await waitForRun(started.data.run.id);
  assert.equal(run.status, "completed", run.error || "Capy device run should complete");
  assert.ok(run.filesChanged.includes("package/capy-device-note.txt"), JSON.stringify(run.filesChanged));
  const output = await api("GET", `/api/projects/${deviceProject.id}/files?path=package/capy-device-note.txt`, { profileId: profile.id });
  assert.equal(output.status, 200);
  assert.match(output.data.content, /Written by Capy device mock/);
  assert.equal(capyMock.threadCreateBodies.length, 1);
  const createBody = capyMock.threadCreateBodies[0];
  assert.deepEqual(createBody.device, { deviceId: "device-1", workspace: { kind: "linked", root: deviceProject.dir } });
  assert.equal(createBody.projectId, undefined);
  assert.match(createBody.message, /linked workspace root/);
  assert.ok(!capyRequests.some((item) => item.method === "POST" && item.url === "/files"));
  assert.ok(!capyRequests.some((item) => item.method === "POST" && /\/threads\/[^/]+\/message$/.test(item.url)));
  assert.ok(!capyRequests.some((item) => item.method === "GET" && /\/attachments/.test(item.url)));
});

test("Capy device mode includes CAPY_PROJECT_ID for a linked workspace thread", async () => {
  const deviceProject = await createProject("Capy Device Project");
  const agent = await createCapyAgent(
    { CAPY_API_KEY: "device-key", CAPY_BASE_URL: mockUrl, CAPY_DEVICE_ID: "device-1", CAPY_PROJECT_ID: "device-project" },
    "Capy Device Project",
  );
  capyMock.streamHook = async () => {
    await fsp.mkdir(path.join(deviceProject.dir, "package"), { recursive: true });
    await fsp.writeFile(path.join(deviceProject.dir, "package", "capy-device-project.txt"), "Written by Capy device project mock.\n", "utf8");
  };
  const started = await api("POST", `/api/projects/${deviceProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Write a device project note", agentId: agent.id },
  });
  assert.equal(started.status, 202);
  const run = await waitForRun(started.data.run.id);
  assert.equal(run.status, "completed", run.error || "Capy device project run should complete");
  assert.ok(run.filesChanged.includes("package/capy-device-project.txt"), JSON.stringify(run.filesChanged));
  assert.equal(capyMock.threadCreateBodies.length, 1);
  const createBody = capyMock.threadCreateBodies[0];
  assert.equal(createBody.projectId, "device-project");
  assert.deepEqual(createBody.device, { deviceId: "device-1", workspace: { kind: "linked", root: deviceProject.dir } });
  assert.match(createBody.message, /complete the task autonomously/);
});

test("Capy cloud run detects conflicts and does not overwrite project changes", async () => {
  const conflictProject = await createProject("Capy Conflict");
  await putFile(conflictProject.id, "package/capy-note.txt", "original content");
  const agent = await createCapyAgent({ CAPY_API_KEY: "conflict-key", CAPY_BASE_URL: mockUrl }, "Capy Conflict");
  capyMock.streamHook = async () => {
    await fsp.writeFile(path.join(conflictProject.dir, "package", "capy-note.txt"), "changed by user during run", "utf8");
  };
  const started = await api("POST", `/api/projects/${conflictProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Conflict run", agentId: agent.id },
  });
  assert.equal(started.status, 202);
  const run = await waitForRun(started.data.run.id);
  assert.equal(run.status, "failed");
  assert.match(run.error || "", /conflicts with project changes/);
  assert.ok(run.steps.some((step) => step.title === "Capy result conflicts detected"));
  const output = await api("GET", `/api/projects/${conflictProject.id}/files?path=package/capy-note.txt`, { profileId: profile.id });
  assert.equal(output.status, 200);
  assert.equal(output.data.content, "changed by user during run");
});

test("Capy cloud run handles unchanged archives and malformed, missing, or undownloadable attachments cleanly", async () => {
  const edgeProject = await createProject("Capy Import Edge Cases");
  await putFile(edgeProject.id, "package/capy-note.txt", "same content");
  const agent = await createCapyAgent({ CAPY_API_KEY: "edge-key", CAPY_BASE_URL: mockUrl }, "Capy Import Edge");
  const startRun = async () => {
    const started = await api("POST", `/api/projects/${edgeProject.id}/agent/runs`, {
      profileId: profile.id,
      body: { prompt: "Edge import case", agentId: agent.id },
    });
    assert.equal(started.status, 202);
    return waitForRun(started.data.run.id);
  };
  capyMock.returnZip = zipOf({ "project/package/capy-note.txt": "same content", "AGENT-REPORT.md": "# Report\n" });
  const unchanged = await startRun();
  assert.equal(unchanged.status, "completed", unchanged.error || "unchanged archive should complete");
  assert.deepEqual(unchanged.filesChanged, []);
  assert.ok(unchanged.steps.some((step) => step.title === "Capy returned no project changes"));

  capyMock.returnZip = Buffer.from("not a zip archive");
  const malformed = await startRun();
  assert.equal(malformed.status, "failed");
  assert.match(malformed.error || "", /not a valid zip|INVALID_ARCHIVE|Capy result import/);

  capyMock.returnZip = null;
  capyMock.attachments = (_id, _query, json) => json(200, { items: [], cursor: null, beforeCursor: null });
  const missing = await startRun();
  assert.equal(missing.status, "failed");
  assert.match(missing.error || "", /completed without returning an attachment/);

  capyMock.attachments = null;
  capyMock.download = (_fileId, _res, json) => json(404, { _tag: "capy/NotFound", message: "Attachment not found" });
  const downloadFailure = await startRun();
  assert.equal(downloadFailure.status, "failed");
  assert.match(downloadFailure.error || "", /capy\/NotFound/);
});

test("Capy credentials can be rotated or removed safely and task packages never contain the API key", async () => {
  const secret = "capy-secret-redaction-98765";
  const agent = await createCapyAgent({ CAPY_API_KEY: secret, CAPY_BASE_URL: mockUrl }, "Capy Credentials");
  const tested = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(tested.data.ok, true, tested.data.message);
  assert.equal(tested.data.providerStatus, "CONNECTED");

  const maskedRoundTrip = await api("PATCH", `/api/agents/${agent.id}`, {
    profileId: profile.id,
    body: { env: { CAPY_API_KEY: "***", CAPY_BASE_URL: mockUrl } },
  });
  assert.equal(maskedRoundTrip.status, 200, JSON.stringify(maskedRoundTrip.data));
  assert.equal(maskedRoundTrip.data.agent.env.CAPY_API_KEY, "***");
  assert.equal(maskedRoundTrip.data.agent.providerStatus, "CONNECTED");
  assert.equal(maskedRoundTrip.data.agent.lastTest?.ok, true);

  const rotated = await api("PATCH", `/api/agents/${agent.id}`, {
    profileId: profile.id,
    body: { env: { CAPY_API_KEY: "rotated-key-123", CAPY_BASE_URL: mockUrl } },
  });
  assert.equal(rotated.status, 200, JSON.stringify(rotated.data));
  assert.equal(rotated.data.agent.providerStatus, "BLOCKED");
  assert.equal(rotated.data.agent.lastTest, null);
  assert.equal(rotated.data.agent.acceptance, null);
  const retested = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(retested.data.ok, true, retested.data.message);
  assert.equal(retested.data.providerStatus, "CONNECTED");

  const removed = await api("PATCH", `/api/agents/${agent.id}`, {
    profileId: profile.id,
    body: { env: { CAPY_BASE_URL: mockUrl } },
  });
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  assert.equal(removed.data.agent.providerStatus, "BLOCKED");
  assert.equal(removed.data.agent.lastTest, null);
  const blockedRun = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Should be blocked after key removal", agentId: agent.id },
  });
  assert.equal(blockedRun.status, 400);
  assert.equal(blockedRun.data.error.code, "CAPY_API_KEY_MISSING");

  const restored = await api("PATCH", `/api/agents/${agent.id}`, {
    profileId: profile.id,
    body: { env: { CAPY_API_KEY: secret, CAPY_BASE_URL: mockUrl } },
  });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  const restoredTest = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(restoredTest.data.ok, true, restoredTest.data.message);

  const redactionProject = await createProject("Capy Redaction");
  const started = await api("POST", `/api/projects/${redactionProject.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Create a redaction note", agentId: agent.id },
  });
  assert.equal(started.status, 202);
  const run = await waitForRun(started.data.run.id);
  assert.equal(run.status, "completed", run.error || "redaction run should complete");
  const runResponse = await api("GET", `/api/ai/runs/${run.id}`, { profileId: profile.id });
  assert.ok(!JSON.stringify(runResponse.data).includes(secret), "run record must not contain the API key");
  const agentList = await api("GET", "/api/agents", { profileId: profile.id });
  assert.equal(agentList.status, 200);
  const listed = agentList.data.agents.find((item: any) => item.id === agent.id);
  assert.ok(listed);
  assert.equal(listed.env.CAPY_API_KEY, "***");
  assert.ok(!JSON.stringify(agentList.data).includes(secret), "agent response must not contain the API key");
  const tasksRes = await api("GET", `/api/projects/${redactionProject.id}/agent-bridge/tasks`, { profileId: profile.id });
  assert.equal(tasksRes.status, 200);
  const task = tasksRes.data.tasks.find((item: any) => item.agentLabel === "Capy");
  assert.ok(task, "Capy cloud run should create an Agent Bridge task");
  const exported = await fetch(`${baseUrl}/api/agent-bridge/tasks/${task.id}/export`, {
    headers: { Authorization: authHeader(profile.id) },
  });
  assert.equal(exported.status, 200);
  const archive = new AdmZip(Buffer.from(await exported.arrayBuffer()));
  for (const entry of archive.getEntries()) {
    const text = entry.getData().toString("utf8");
    assert.ok(!text.includes(secret), `task package entry ${entry.entryName} must not contain the API key`);
  }
  assert.ok(capyRequests.some((item) => item.headers.authorization === `Bearer ${secret}`), "mock API should have received the real bearer token");
});

test("DeepAI Code CLI runs with model/mode flags, parses stream-json, and records changed files", async () => {
  const fakeDeepAi = path.join(tempDir, "fake-deepai.mjs");
  await fsp.writeFile(
    fakeDeepAi,
    `import fs from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("deepai 0.0.0-test"); process.exit(0); }
const outputIndex = args.indexOf("--output-format");
if (args[0] === "chat" && outputIndex >= 0 && args[outputIndex + 1] === "json") {
  console.log(JSON.stringify({ status: "completed", model: "test-model" }));
  process.exit(0);
}
fs.mkdirSync("package", { recursive: true });
fs.writeFileSync("package/deepai-note.txt", "args=" + args.join("|") + "\\n");
console.log(JSON.stringify({ type: "start", model: "test-model" }));
console.log(JSON.stringify({ type: "tool_start", tool: "file_change", subject: "package/deepai-note.txt" }));
console.log(JSON.stringify({ type: "tool_end", tool: "file_change", status: "completed", subject: "package/deepai-note.txt" }));
console.log(JSON.stringify({ type: "message_delta", text: "Edited package/deepai-note.txt." }));
console.log(JSON.stringify({ type: "result", status: "completed", result: "DeepAI fake run completed." }));
`,
    "utf8",
  );
  const fakeDeepAiCmd = path.join(tempDir, "fake-deepai.cmd");
  await fsp.writeFile(fakeDeepAiCmd, `@echo off\r\n"${process.execPath}" "${fakeDeepAi}" %*\r\n`, "utf8");
  const created = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: {
      kind: "deepai-code",
      name: "DeepAI Code Test",
      executable: fakeDeepAiCmd,
      argsTemplate: ["chat", "-p", "{prompt}", "--output-format", "stream-json", "--mode", "accept-edits"],
      instructionStyle: "agents-md",
      model: "test-model",
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const agent = created.data.agent;
  assert.equal(agent.integration, "cli");
  assert.equal(agent.providerStatus, "BLOCKED");
  const approved = await api("POST", `/api/agents/${agent.id}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: true },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const tested = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(tested.status, 200);
  assert.equal(tested.data.ok, true, tested.data.message);
  assert.equal(tested.data.providerStatus, "CONNECTED");

  const started = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Add a DeepAI note file", agentId: agent.id },
  });
  assert.equal(started.status, 202, JSON.stringify(started.data));
  const run = await waitForRun(started.data.run.id);
  assert.equal(run.status, "completed", run.error || "DeepAI run should complete");
  assert.equal(run.agentKind, "deepai-code");
  assert.ok(run.filesChanged.includes("package/deepai-note.txt"), JSON.stringify(run.filesChanged));
  assert.match(run.summary || "", /DeepAI fake run completed/);
  assert.ok(run.steps.some((step) => step.title.includes("file_change")));
  assert.ok(run.steps.some((step) => step.title.includes("DeepAI Code Test reply")));
  const output = await api("GET", `/api/projects/${project.id}/files?path=package/deepai-note.txt`, { profileId: profile.id });
  assert.equal(output.status, 200);
  assert.match(output.data.content, /--mode\|auto/);
  assert.match(output.data.content, /--model\|test-model/);
});

test("FreeCode and Freebuff keep Copy to Agent packages while exposing automated integrations", async () => {
  for (const kind of ["freecode", "freebuff"] as const) {
    const dummy = path.join(tempDir, `${kind}-dummy.exe`);
    await fsp.writeFile(dummy, "not a real executable", "utf8");
    const created = await api("POST", "/api/agents", {
      profileId: profile.id,
      body: { kind, name: `${kind} provider`, executable: dummy },
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const agent = created.data.agent;
    assert.equal(agent.integration, kind === "freecode" ? "desktop" : "cli-interactive");
    assert.equal(agent.providerStatus, "BLOCKED");
    assert.equal(agent.executable, dummy);

    const approved = await api("POST", `/api/agents/${agent.id}/approve`, {
      profileId: profile.id,
      body: { fileAccess: true, shell: false },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));

    const task = await api("POST", `/api/projects/${project.id}/agents/${agent.id}/copy-task`, {
      profileId: profile.id,
      body: { prompt: `Review the project with ${kind}` },
    });
    assert.equal(task.status, 201, JSON.stringify(task.data));
    assert.equal(task.data.task.agentLabel, agent.name);
    assert.ok(task.data.task.packageFiles.some((file: any) => file.path === "START-HERE.md"));
    const exported = await fetch(`${baseUrl}/api/agent-bridge/tasks/${task.data.task.id}/export`, {
      headers: { Authorization: authHeader(profile.id) },
    });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get("content-type") || "", /application\/zip/);
    const archive = new AdmZip(Buffer.from(await exported.arrayBuffer()));
    assert.ok(archive.getEntries().some((entry) => entry.entryName === "START-HERE.md"));
  }
});

test("Freebuff interactive CLI driver runs through MashForge, reviews, and rolls back", async () => {
  const dir = path.join(tempDir, "fake-freebuff");
  await fsp.mkdir(dir, { recursive: true });
  const script = path.join(dir, "fake-freebuff.mjs");
  await fsp.writeFile(
    script,
    `import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("0.2.39"); process.exit(0); }
if (args[0] === "doctor") { console.log("Freebuff doctor\\nFreebuff CLI 0.2.39 on win32 x64\\n9 checks passed."); process.exit(0); }
const cwdIndex = args.indexOf("--cwd");
const cwd = cwdIndex >= 0 ? args[cwdIndex + 1] : process.cwd();
const prompt = "Enter a coding task or / for commands\\n";
process.stdout.write(prompt);
let buffer = "";
let done = false;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  if (!done && (buffer.includes("\\r") || buffer.includes("\\n"))) {
    done = true;
    fs.mkdirSync(path.join(cwd, "package"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "package", "freebuff-note.txt"), "Created by fake Freebuff.\\n");
    setTimeout(() => process.stdout.write(prompt), 200);
  }
});
setInterval(() => {}, 1000);
`,
    "utf8",
  );
  const cmd = path.join(dir, "fake-freebuff.cmd");
  await fsp.writeFile(cmd, `@echo off\r\nnode "%~dp0fake-freebuff.mjs" %*\r\n`, "utf8");

  const created = await api("POST", "/api/agents", {
    profileId: profile.id,
    body: { kind: "freebuff", name: "Freebuff Fake", executable: cmd },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const agent = created.data.agent;
  assert.equal(agent.integration, "cli-interactive");
  const approved = await api("POST", `/api/agents/${agent.id}/approve`, {
    profileId: profile.id,
    body: { fileAccess: true, shell: true },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const tested = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
  assert.equal(tested.status, 200);
  assert.equal(tested.data.ok, true, tested.data.message);
  assert.equal(tested.data.providerStatus, "CONNECTED");

  const started = await api("POST", `/api/projects/${project.id}/agent/runs`, {
    profileId: profile.id,
    body: { prompt: "Create package/freebuff-note.txt", agentId: agent.id },
  });
  assert.equal(started.status, 202, JSON.stringify(started.data));
  const run = await waitForRun(started.data.run.id);
  assert.equal(run.status, "completed", run.error || "Freebuff fake run should complete");
  assert.equal(run.agentKind, "freebuff");
  assert.ok(run.filesChanged.includes("package/freebuff-note.txt"), JSON.stringify(run.filesChanged));
  assert.match(run.summary || "", /Enter a coding task|Freebuff/);
  const output = await api("GET", `/api/projects/${project.id}/files?path=package/freebuff-note.txt`, { profileId: profile.id });
  assert.equal(output.status, 200);
  assert.match(output.data.content, /Created by fake Freebuff/);

  const rejected = await api("POST", `/api/ai/runs/${run.id}/review`, { profileId: profile.id, body: { action: "reject" } });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
  const afterReject = await api("GET", `/api/projects/${project.id}/files?path=package/freebuff-note.txt`, { profileId: profile.id });
  assert.equal(afterReject.status, 404);
});

test("FreeCode Desktop preload/CDP driver runs through MashForge, reviews, and rolls back", async () => {
  const dir = path.join(tempDir, "fake-freecode");
  const dataDir = path.join(dir, "data");
  const recentDir = path.join(dataDir, "recent-projects");
  await fsp.mkdir(recentDir, { recursive: true });
  await fsp.writeFile(path.join(recentDir, "fake.json"), "[]", "utf8");
  const localState = path.join(dir, "Local State");
  await fsp.writeFile(localState, "fake local state", "utf8");
  const script = path.join(dir, "fake-freecode.mjs");
  await fsp.writeFile(
    script,
    `import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(${JSON.stringify(path.join(repoRoot, "package.json"))});
const { WebSocketServer } = require("ws");
const args = process.argv.slice(2);
const portArg = args.find((arg) => arg.startsWith("--remote-debugging-port="));
const port = Number(portArg ? portArg.split("=")[1] : 0);
const home = process.env.FREECODE_HOME || "";
let projectDir = "";
let promptText = "";
function readRecent() {
  const dir = path.join(home, "recent-projects");
  const entries = [];
  for (const name of fs.readdirSync(dir).filter((item) => item.endsWith(".json"))) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      if (Array.isArray(parsed)) entries.push(...parsed);
    } catch {}
  }
  const seen = new Set();
  return entries.filter((entry) => entry && entry.id && !seen.has(entry.id) && seen.add(entry.id));
}
function handle(expression) {
  if (expression.includes("localFreecode.status")) {
    return { connected: true, user: { id: "fake-user", name: "Fake User", tier: "free" } };
  }
  if (expression.includes("localFreecode.recent")) {
    return { _tag: "Success", value: readRecent() };
  }
  if (expression.includes("localFreecode.createChat")) {
    const match = expression.match(/createChat\\("([^"]+)"/);
    const projectId = match ? match[1] : "";
    const entry = readRecent().find((item) => item.id === projectId);
    projectDir = entry?.location?.directory || "";
    return { _tag: "Success", value: { id: "fake-chat", projectId } };
  }
  if (expression.includes("localFreecode.prompt")) {
    const match = expression.match(/prompt\\("(?:[^"\\\\]|\\\\.)*", ("(?:[^"\\\\]|\\\\.)*")/);
    promptText = match ? JSON.parse(match[1]) : "";
    if (projectDir) {
      fs.mkdirSync(path.join(projectDir, "package"), { recursive: true });
      fs.writeFileSync(path.join(projectDir, "package", "freecode-note.txt"), "Created by fake FreeCode.\\n");
    }
    return { _tag: "Success", value: { messageId: "msg-1" } };
  }
  if (expression.includes("localFreecode.snapshot")) {
    return {
      _tag: "Success",
      value: {
        busy: false,
        taskTurn: { id: "msg-1", outcome: "succeeded" },
        messages: [
          { id: "msg-1", type: "user", text: promptText },
          {
            id: "msg-2",
            type: "assistant",
            usage: { model: "FakeFreecode" },
            content: [
              { id: "tool-1", type: "tool", name: "write", state: { status: "completed", content: [{ type: "text", text: "Created file" }] } },
              { type: "text", text: "Fake FreeCode completed." },
            ],
          },
        ],
      },
    };
  }
  return null;
}
const server = http.createServer((req, res) => {
  if (req.url === "/json") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify([{ type: "page", url: "file:///fake/local.html", webSocketDebuggerUrl: "ws://127.0.0.1:" + port + "/devtools/page/1" }]));
    return;
  }
  res.writeHead(404);
  res.end();
});
const wss = new WebSocketServer({ server, path: "/devtools/page/1" });
wss.on("connection", (ws) => {
  ws.on("message", (data) => {
    const message = JSON.parse(String(data));
    if (message.method === "Runtime.evaluate") {
      const value = handle(message.params.expression);
      ws.send(JSON.stringify({ id: message.id, result: { result: { type: "object", value } } }));
    }
  });
});
server.listen(port, "127.0.0.1");
`,
    "utf8",
  );
  const cmd = path.join(dir, "fake-freecode.cmd");
  await fsp.writeFile(cmd, `@echo off\r\nnode "%~dp0fake-freecode.mjs" %*\r\n`, "utf8");

  const previousData = process.env.MASHFORGE_FREECODE_DATA_DIR;
  const previousState = process.env.MASHFORGE_FREECODE_LOCAL_STATE;
  process.env.MASHFORGE_FREECODE_DATA_DIR = dataDir;
  process.env.MASHFORGE_FREECODE_LOCAL_STATE = localState;
  try {
    const created = await api("POST", "/api/agents", {
      profileId: profile.id,
      body: { kind: "freecode", name: "FreeCode Fake", executable: cmd },
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const agent = created.data.agent;
    assert.equal(agent.integration, "desktop");
    const approved = await api("POST", `/api/agents/${agent.id}/approve`, {
      profileId: profile.id,
      body: { fileAccess: true, shell: true },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    const tested = await api("POST", `/api/agents/${agent.id}/test`, { profileId: profile.id });
    assert.equal(tested.status, 200);
    assert.equal(tested.data.ok, true, tested.data.message);
    assert.equal(tested.data.providerStatus, "CONNECTED");

    const started = await api("POST", `/api/projects/${project.id}/agent/runs`, {
      profileId: profile.id,
      body: { prompt: "Create package/freecode-note.txt", agentId: agent.id },
    });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    const run = await waitForRun(started.data.run.id, 30_000);
    assert.equal(run.status, "completed", run.error || "FreeCode fake run should complete");
    assert.equal(run.agentKind, "freecode");
    assert.equal(run.model, "FakeFreecode");
    assert.ok(run.filesChanged.includes("package/freecode-note.txt"), JSON.stringify(run.filesChanged));
    assert.match(run.summary || "", /Fake FreeCode completed/);
    assert.ok(run.steps.some((step) => step.title.includes("FreeCode tool: write")));
    const output = await api("GET", `/api/projects/${project.id}/files?path=package/freecode-note.txt`, { profileId: profile.id });
    assert.equal(output.status, 200);
    assert.match(output.data.content, /Created by fake FreeCode/);

    const rejected = await api("POST", `/api/ai/runs/${run.id}/review`, { profileId: profile.id, body: { action: "reject" } });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
    const afterReject = await api("GET", `/api/projects/${project.id}/files?path=package/freecode-note.txt`, { profileId: profile.id });
    assert.equal(afterReject.status, 404);
  } finally {
    if (previousData === undefined) delete process.env.MASHFORGE_FREECODE_DATA_DIR;
    else process.env.MASHFORGE_FREECODE_DATA_DIR = previousData;
    if (previousState === undefined) delete process.env.MASHFORGE_FREECODE_LOCAL_STATE;
    else process.env.MASHFORGE_FREECODE_LOCAL_STATE = previousState;
  }
});
