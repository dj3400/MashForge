#!/usr/bin/env node
/**
 * MashForge — Playwright E2E + visual QA suite.
 *
 * Run from the mashforge repo:
 *   node tests/e2e/run.mjs
 *
 * Starts its own backend on port 8799 with a fresh data dir under
 * ~/.capy/work/mashforge-qa/, drives system Chrome headless via playwright-core,
 * saves screenshots to tests/e2e/screenshots/, and exits non-zero on failure.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME_PATH = [
  process.env.MASHFORGE_CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
].find((p) => p && fs.existsSync(p)) || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const SHOTS_DIR = path.join(__dirname, "screenshots");
const QA_ROOT = path.join(os.tmpdir(), "mashforge-qa");
const DATA_DIR = path.join(QA_ROOT, `data-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const IS_WIN = process.platform === "win32";
const DEFAULT_TIMEOUT = 10000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

let serverChild = null;
let serverLog = { out: "", err: "", exited: null };
let serverLogsPrinted = false;

function spawnServer(entry) {
  const env = { ...process.env, PORT: String(PORT), MASHFORGE_DATA_DIR: DATA_DIR, MASHFORGE_DEMO_BOTS: "1", MASHFORGE_SEED_DIR: path.join(REPO_ROOT, "server", "__tests__", "fixtures", "seed") };
  delete env.MASHFORGE_PORT;
  const command = `npx tsx ${entry}`;
  const child = IS_WIN
    ? spawn("cmd.exe", ["/d", "/s", "/c", command], {
        cwd: REPO_ROOT,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
    : spawn("npx", ["tsx", entry], {
        cwd: REPO_ROOT,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
  child.stdout.on("data", (d) => {
    serverLog.out += d.toString();
  });
  child.stderr.on("data", (d) => {
    serverLog.err += d.toString();
  });
  child.on("exit", (code, signal) => {
    if (serverChild === child) serverLog.exited = { code, signal };
  });
  serverChild = child;
  return child;
}

function killServer() {
  const child = serverChild;
  if (!child) return;
  serverChild = null;
  if (IS_WIN) {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {
      /* ignore */
    }
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
}

async function waitForHealth(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (serverLog.exited) return false;
    try {
      const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await sleep(300);
  }
  return false;
}

async function isHealthy() {
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function servesHtml() {
  try {
    const res = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(3000) });
    const ct = res.headers.get("content-type") || "";
    return res.ok && ct.includes("text/html");
  } catch {
    return false;
  }
}

function printServerLogs() {
  if (serverLogsPrinted) return;
  serverLogsPrinted = true;
  console.error("[e2e] server exit state:", JSON.stringify(serverLog.exited));
  if (serverLog.err.trim()) console.error("[e2e] server stderr:\n" + serverLog.err.trim().slice(-4000));
  if (serverLog.out.trim()) console.error("[e2e] server stdout:\n" + serverLog.out.trim().slice(-2000));
}

async function startApp() {
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1200) });
    if (res.ok) {
      console.error(`[e2e] port ${PORT} already has a server answering /api/health — refusing to reuse it. Stop that process and re-run.`);
      process.exit(1);
    }
  } catch {
    /* port is free */
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  spawnServer("server/index.ts");
  if (!(await waitForHealth(45000))) {
    console.error(`[e2e] server failed to start on ${BASE} (npx tsx server/index.ts)`);
    printServerLogs();
    killServer();
    process.exit(1);
  }
  if (await servesHtml()) return "npx tsx server/index.ts";

  console.log(`[warn] npx tsx server/index.ts is healthy on ${BASE} but does not serve the built renderer at / (API-only entry).`);
  console.log("[warn] Restarting via tests/e2e/serve.ts, which calls startServer({ staticDir: dist }) — same backend, built UI.");
  killServer();
  await sleep(900);
  serverLog = { out: "", err: "", exited: null };
  serverLogsPrinted = false;
  spawnServer("tests/e2e/serve.ts");
  if (!(await waitForHealth(45000)) || !(await servesHtml())) {
    console.error("[e2e] fallback server (tests/e2e/serve.ts) failed to start or still does not serve HTML");
    printServerLogs();
    killServer();
    process.exit(1);
  }
  return "tests/e2e/serve.ts (startServer with staticDir=dist)";
}

// ---------------------------------------------------------------------------
// Step runner + helpers
// ---------------------------------------------------------------------------

const results = [];
let failedRequired = 0;

async function runStep(name, page, fn, { required = true } = {}) {
  const t0 = Date.now();
  try {
    const info = await fn();
    results.push({ name, ok: true, info: info || "", ms: Date.now() - t0, required });
    console.log(`PASS  ${name}${info ? ` — ${info}` : ""}`);
    return true;
  } catch (err) {
    const msg = (err && err.message ? err.message : String(err)).split("\n").slice(0, 3).join(" | ");
    let diag = "";
    if (page) {
      try {
        const url = page.url();
        const text = await page.evaluate(() =>
          (document.body ? document.body.innerText : "").replace(/\s+/g, " ").trim().slice(0, 360),
        );
        diag = `\n        url: ${url}\n        text: ${text}`;
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
        await page.screenshot({ path: path.join(SHOTS_DIR, `fail-${slug}.png`), fullPage: false }).catch(() => {});
      } catch {
        /* ignore diagnostics errors */
      }
    }
    results.push({ name, ok: false, error: msg, diag, ms: Date.now() - t0, required });
    if (required) failedRequired += 1;
    console.log(`FAIL  ${name} — ${msg}${diag}`);
    if (!(await isHealthy())) {
      console.log("[e2e] server stopped responding during this step — server logs follow");
      printServerLogs();
    }
    return false;
  }
}

async function runFlow(title, steps) {
  console.log(`\n== ${title} ==`);
  let failed = false;
  for (const step of steps) {
    if (failed && !step.always) {
      results.push({ name: step.name, ok: false, skipped: true, error: "skipped after earlier failure in this flow", required: true });
      console.log(`SKIP  ${step.name} — earlier step in this flow failed`);
      continue;
    }
    const ok = await runStep(step.name, step.page, step.fn, step);
    if (!ok) failed = true;
  }
}

async function visible(locator, timeout = DEFAULT_TIMEOUT) {
  const target = locator.first();
  await target.waitFor({ state: "visible", timeout });
  return target;
}

async function waitUntil(fn, timeout = DEFAULT_TIMEOUT, interval = 150) {
  const deadline = Date.now() + timeout;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await sleep(interval);
  }
  throw lastErr || new Error("Timed out waiting for condition");
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS_DIR, name), fullPage: false });
  return name;
}

async function getArenaState(page) {
  return page.evaluate(async () => {
    const token = localStorage.getItem("mashforge.sessionToken") || "";
    const arenaId = new URLSearchParams(location.search).get("arena") || "";
    const res = await fetch(`/api/arena/${encodeURIComponent(arenaId)}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    return res.json();
  });
}

function findMe(state) {
  if (!state || !Array.isArray(state.players)) return null;
  return state.players.find((p) => p.handle === "qaplayer") || state.players.find((p) => p.name === "QA Player") || null;
}

function attachDiagnostics(page, label) {
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push({ label, kind: "console", text: msg.text(), url: page.url() });
    }
  });
  page.on("pageerror", (err) => {
    errors.push({ label, kind: "pageerror", text: err?.message || String(err), url: page.url() });
  });
  return errors;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  fs.mkdirSync(QA_ROOT, { recursive: true });
  const mcDir = fs.mkdtempSync(path.join(os.tmpdir(), "mashforge-e2e-mc-"));
  fs.mkdirSync(path.join(mcDir, "resourcepacks"), { recursive: true });
  const mcLauncher = path.join(mcDir, "FakeMinecraftLauncher.cmd");
  const mcMarker = path.join(mcDir, "launched.txt");
  fs.writeFileSync(mcLauncher, `@echo off\r\necho launched > "${mcMarker}"\r\n`, "utf8");
  for (const f of fs.readdirSync(SHOTS_DIR)) {
    if (f.startsWith("fail-")) fs.rmSync(path.join(SHOTS_DIR, f), { force: true });
  }

  const mode = await startApp();
  console.log(`[e2e] app ready at ${BASE} via ${mode}`);
  console.log(`[e2e] fresh data dir: ${DATA_DIR}`);
  const distIndex = path.join(REPO_ROOT, "dist", "index.html");
  if (fs.existsSync(distIndex)) {
    console.log(`[e2e] dist/index.html built: ${fs.statSync(distIndex).mtime.toISOString()}`);
  }

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(DEFAULT_TIMEOUT);
  const hostErrors = attachDiagnostics(page, "host");
  let ctx2 = null;
  let guest = null;
  let guestProfileId = "";
  let guestSessionToken = "";
  const guestErrors = [];
  let inviteCode = "";

  try {
    // -----------------------------------------------------------------------
    // A. Onboarding
    // -----------------------------------------------------------------------
    await runFlow("A. Onboarding", [
      {
        name: "A1 goto / redirects to /onboarding and shows the form",
        page,
        fn: async () => {
          await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
          await page.waitForURL(/\/onboarding$/, { timeout: 15000 });
          await visible(page.getByLabel("Display name"), 15000);
          await sleep(350);
          await shot(page, "onboarding.png");
          return page.url();
        },
      },
      {
        name: "A2 create 'QA Player' → /discover with heading Discover",
        page,
        fn: async () => {
          await page.getByLabel("Display name").fill("QA Player");
          await page.getByRole("button", { name: /Enter MashForge/i }).click();
          await page.waitForURL(/\/discover$/, { timeout: 15000 });
          await visible(page.getByRole("heading", { name: /Discover/i }), 15000);
          return page.url();
        },
      },
    ]);

    // -----------------------------------------------------------------------
    // B. Discover
    // -----------------------------------------------------------------------
    await runFlow("B. Discover", [
      {
        name: "B1 featured title + mashup cards render",
        page,
        fn: async () => {
          const featured = page.getByRole("region", { name: "Featured mashups" });
          const titleEl = await visible(featured.getByRole("heading", { level: 2 }), 15000);
          const title = ((await titleEl.textContent()) || "").trim();
          if (!title) throw new Error("featured title is empty");
          const cardLinks = page.getByRole("link").filter({ has: page.locator("img") });
          await waitUntil(async () => (await cardLinks.count()) >= 5, 15000);
          const count = await cardLinks.count();
          await sleep(500);
          await shot(page, "discover.png");
          return `featured "${title}", ${count} card links`;
        },
      },
      {
        name: "B2 search 'SkyCraft' in browse search shows SkyCraft card",
        page,
        fn: async () => {
          await page.getByLabel("Search mashups").fill("SkyCraft");
          const browse = page.locator("#browse");
          await visible(browse.getByRole("link", { name: "SkyCraft" }), 15000);
          const count = await browse.getByRole("link").filter({ has: page.locator("img") }).count();
          return `${count} browse result(s)`;
        },
      },
      {
        name: "B3 click SkyCraft card → /m/skycraft with heading + Play button",
        page,
        fn: async () => {
          await page.locator("#browse").getByRole("link", { name: "SkyCraft" }).first().click({ position: { x: 16, y: 16 } });
          await page.waitForURL(/\/m\/skycraft$/, { timeout: 15000 });
          await visible(page.getByRole("heading", { name: "SkyCraft", level: 1 }), 15000);
          await visible(page.getByRole("button", { name: "Play", exact: true }), 15000);
          await sleep(500);
          await shot(page, "detail.png");
          return page.url();
        },
      },
    ]);

    // -----------------------------------------------------------------------
    // C. Play flow
    // -----------------------------------------------------------------------
    await runFlow("C. Play flow", [
      {
        name: "C1 click Play → PlayFlow overlay appears",
        page,
        fn: async () => {
          await page.getByRole("button", { name: "Play", exact: true }).first().click();
          const overlay = page.getByRole("dialog", { name: /Playing SkyCraft/i });
          await visible(overlay, 5000);
          await visible(overlay.getByText(/Grabbing files|Setting things up|Playing/).first(), 3000);
          await sleep(260);
          await shot(page, "playflow.png");
          return "overlay visible";
        },
      },
      {
        name: "C2 navigate to /play/skycraft?arena=… (≤20s)",
        page,
        fn: async () => {
          await page.waitForURL(/\/play\/skycraft\?.*arena=/, { timeout: 20000 });
          return page.url();
        },
      },
      {
        name: "C3 arena canvas + 'MashForge Arena' visible",
        page,
        fn: async () => {
          await page.locator("canvas").first().waitFor({ state: "visible", timeout: 15000 });
          await visible(page.getByText("MashForge Arena").first(), 15000);
          return "canvas + label visible";
        },
      },
      {
        name: "C4 press D for 500ms → player moves right",
        page,
        fn: async () => {
          const before = await waitUntil(async () => {
            const res = await getArenaState(page);
            const st = res?.state;
            if (!st || st.status !== "playing") return null;
            const me = findMe(st);
            return me ? { x: me.x, y: me.y } : null;
          }, 9000, 200);
          await page.keyboard.down("d");
          await sleep(500);
          await page.keyboard.up("d");
          await sleep(350);
          const after = await getArenaState(page);
          const meAfter = findMe(after?.state);
          if (!meAfter) throw new Error("player not found in arena state after pressing D");
          const dx = meAfter.x - before.x;
          if (dx < 30) {
            throw new Error(`player did not move right after pressing D (x ${before.x.toFixed(1)} → ${meAfter.x.toFixed(1)})`);
          }
          await shot(page, "arena.png");
          await shot(page, "arena-solo.png");
          return `moved right ${dx.toFixed(0)}px (x ${before.x.toFixed(0)} → ${meAfter.x.toFixed(0)})`;
        },
      },
      {
        name: "C5 click Leave → back to /m/skycraft",
        page,
        fn: async () => {
          await page.getByRole("button", { name: /^Leave$/ }).first().click();
          await page.waitForURL(/\/m\/skycraft$/, { timeout: 10000 });
          await visible(page.getByRole("heading", { name: "SkyCraft", level: 1 }), 10000);
          return page.url();
        },
      },
    ]);

    // -----------------------------------------------------------------------
    // D. Library
    // -----------------------------------------------------------------------
    await runFlow("D. Library", [
      {
        name: "D1 /library shows SkyCraft installed",
        page,
        fn: async () => {
          await page.goto(`${BASE}/library`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Library", level: 1 }), 15000);
          await visible(page.getByRole("link", { name: "SkyCraft" }), 15000);
          await visible(page.getByRole("button", { name: /^Uninstall SkyCraft/i }), 10000);
          await sleep(400);
          await shot(page, "library.png");
          return "SkyCraft installed";
        },
      },
      {
        name: "D2 uninstall → confirm 'Uninstall & restore files' → empty state",
        page,
        fn: async () => {
          await page.getByRole("button", { name: /^Uninstall SkyCraft/i }).first().click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText(/Uninstall SkyCraft\?/i), 5000);
          await modal.getByRole("button", { name: /Uninstall & restore files/i }).click();
          await visible(page.getByText("Your mashups live here"), 10000);
          return "empty state shown";
        },
      },
    ]);

    // -----------------------------------------------------------------------
    // E. Create
    // -----------------------------------------------------------------------
    await runFlow("E. Create", [
      {
        name: "E1 /create shows My games grid (Minecraft, Skyrim)",
        page,
        fn: async () => {
          await page.goto(`${BASE}/create`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /My games/i }), 15000);
          await visible(page.getByRole("button", { name: /Minecraft/ }), 15000);
          await visible(page.getByRole("button", { name: /Skyrim/ }), 15000);
          return "My games grid visible";
        },
      },
      {
        name: "E2 select Minecraft + Skyrim → 'Mash with AI' button",
        page,
        fn: async () => {
          await page.getByRole("button", { name: /Minecraft/ }).first().click();
          await page.getByRole("button", { name: /Skyrim/ }).first().click();
          await visible(page.getByRole("button", { name: /Mash with AI/i }), 5000);
          await sleep(400);
          await shot(page, "create.png");
          return "two games selected";
        },
      },
      {
        name: "E3 click 'Mash with AI' → instructions modal with non-empty pre",
        page,
        fn: async () => {
          await page.getByRole("button", { name: /Mash with AI/i }).click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText("Instructions for your coding agent"), 5000);
          await waitUntil(async () => {
            const t = await modal.locator("pre").first().textContent().catch(() => "");
            return Boolean(t && t.trim().length > 40);
          }, 10000);
          const len = ((await modal.locator("pre").first().textContent()) || "").trim().length;
          await sleep(250);
          await shot(page, "instructions.png");
          return `instructions length ${len}`;
        },
      },
      {
        name: "E4 fill 'QA Mash' + Save as draft → My mashups tab + Draft pill",
        page,
        fn: async () => {
          const modal = page.getByRole("dialog");
          await modal.getByLabel("Mashup name").fill("QA Mash");
          await modal.getByRole("button", { name: /Save as draft/i }).click();
          await visible(page.getByRole("button", { name: /My mashups/i }), 10000);
          await visible(page.getByText("QA Mash").first(), 10000);
          await visible(page.getByText("Draft", { exact: true }).first(), 5000);
          return "draft saved in My mashups";
        },
      },
      {
        name: "E5 Publish → confirm 'Publish mashup' → Published pill",
        page,
        fn: async () => {
          await page.getByRole("button", { name: "Publish", exact: true }).first().click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText(/Publish QA Mash/i), 5000);
          await modal.getByRole("button", { name: /Publish mashup/i }).click();
          await visible(page.getByText("Published", { exact: true }).first(), 10000);
          return "published";
        },
      },
      {
        name: "E6 /discover?q=QA%20Mash lists QA Mash",
        page,
        fn: async () => {
          await page.goto(`${BASE}/discover?q=QA%20Mash`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("link", { name: "QA Mash" }).first(), 15000);
          return "found in Discover search";
        },
      },
      {
        name: "E7 /m/qa-mash shows heading QA Mash",
        page,
        fn: async () => {
          await page.goto(`${BASE}/m/qa-mash`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "QA Mash", level: 1 }), 10000);
          return page.url();
        },
      },
    ]);

    // -----------------------------------------------------------------------
    // F. MashForge Net + two-player
    // -----------------------------------------------------------------------
    await runFlow("F. MashForge Net + two-player", [
      {
        name: "F1 /net loads with 'Create a lobby'",
        page,
        fn: async () => {
          await page.goto(`${BASE}/net`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /MashForge Net/i, level: 1 }), 15000);
          await visible(page.getByRole("button", { name: /Create a lobby/i }), 15000);
          await sleep(700);
          await shot(page, "net.png");
          return "net page ready";
        },
      },
      {
        name: "F2 create public lobby 'QA Lobby' → /net/lobby/<id> + heading",
        page,
        fn: async () => {
          await page.getByRole("button", { name: /Create a lobby/i }).first().click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText(/Create a MashForge Net lobby/i), 5000);
          const select = modal.getByLabel("Multiplayer mashup");
          await waitUntil(async () => (await select.locator("option").count()) > 1, 10000);
          const values = await select.locator("option").evaluateAll((opts) => opts.map((o) => o.value).filter(Boolean));
          if (!values.length) throw new Error("no multiplayer mashup options in create-lobby modal");
          await select.selectOption(values[0]);
          await modal.getByLabel("Lobby name").fill("QA Lobby");
          await modal.getByRole("button", { name: /Public lobby/i }).click();
          await modal.getByRole("button", { name: "Create lobby", exact: true }).click();
          await page.waitForURL(/\/net\/lobby\/[^/]+$/, { timeout: 15000 });
          await visible(page.getByRole("heading", { name: "QA Lobby", level: 1 }), 10000);
          return `${page.url()} (mashup ${values[0]})`;
        },
      },
      {
        name: "F3 read invite code from lobby invite link",
        page,
        fn: async () => {
          const text = await visible(page.locator(".lobby-invite-row code"), 10000).then((el) => el.textContent());
          const m = (text || "").match(/\/j\/([a-z0-9-]+)/i);
          if (!m) throw new Error(`invite code not found in "${text}"`);
          inviteCode = m[1];
          return inviteCode;
        },
      },
      {
        name: "F4 host sends chat 'hello from host' and sees it",
        page,
        fn: async () => {
          const input = page.getByLabel("Lobby chat message");
          await input.fill("hello from host");
          await input.press("Enter");
          await visible(page.getByText("hello from host").first(), 8000);
          return "chat visible";
        },
      },
      {
        name: "F5 guest profile 'QA Guest' created → /discover",
        fn: async () => {
          ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
          guest = await ctx2.newPage();
          guest.setDefaultTimeout(DEFAULT_TIMEOUT);
          guestErrors.push(...attachDiagnostics(guest, "guest"));
          await guest.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
          await guest.waitForURL(/\/onboarding$/, { timeout: 15000 });
          await visible(guest.getByLabel("Display name"), 15000);
          await guest.getByLabel("Display name").fill("QA Guest");
          await guest.getByRole("button", { name: /Enter MashForge/i }).click();
          await guest.waitForURL(/\/discover$/, { timeout: 15000 });
          guestProfileId = await guest.evaluate(() => localStorage.getItem("mashforge.profileId") || "");
          guestSessionToken = await guest.evaluate(() => localStorage.getItem("mashforge.sessionToken") || "");
          return guest.url();
        },
        get page() {
          return guest;
        },
      },
      {
        name: "F6 guest joins /j/<code> → lobby with QA Lobby + both players",
        get page() {
          return guest;
        },
        fn: async () => {
          await guest.goto(`${BASE}/j/${inviteCode}`, { waitUntil: "domcontentloaded" });
          await guest.waitForURL(/\/net\/lobby\/[^/]+$/, { timeout: 15000 });
          await visible(guest.getByRole("heading", { name: "QA Lobby", level: 1 }), 10000);
          await visible(guest.getByText("QA Player").first(), 10000);
          await visible(guest.getByText("QA Guest").first(), 10000);
          return guest.url();
        },
      },
      {
        name: "F7 host sees QA Guest in the lobby",
        page,
        fn: async () => {
          await visible(page.getByText("QA Guest").first(), 10000);
          return "guest visible to host";
        },
      },
      {
        name: "F8 guest sends chat 'hi host' and sees it",
        get page() {
          return guest;
        },
        fn: async () => {
          const input = guest.getByLabel("Lobby chat message");
          await input.fill("hi host");
          await input.press("Enter");
          await visible(guest.getByText("hi host").first(), 8000);
          return "guest chat visible";
        },
      },
      {
        name: "F9 host sees 'hi host' + lobby screenshot",
        page,
        fn: async () => {
          await visible(page.getByText("hi host").first(), 10000);
          await sleep(450);
          await shot(page, "lobby.png");
          return "chat relayed to host";
        },
      },
      {
        name: "F10 host clicks 'Start session for everyone' → both navigate to /play/",
        page,
        fn: async () => {
          await page.getByRole("button", { name: /Start session for everyone/i }).click();
          await Promise.all([
            page.waitForURL(/\/play\//, { timeout: 15000 }),
            guest.waitForURL(/\/play\//, { timeout: 15000 }),
          ]);
          return `host: ${page.url()} | guest: ${guest.url()}`;
        },
      },
      {
        name: "F11 both pages show arena canvas + 'MashForge Arena'",
        page,
        fn: async () => {
          await Promise.all([
            page.locator("canvas").first().waitFor({ state: "visible", timeout: 15000 }),
            guest.locator("canvas").first().waitFor({ state: "visible", timeout: 15000 }),
          ]);
          await visible(page.getByText("MashForge Arena").first(), 10000);
          await visible(guest.getByText("MashForge Arena").first(), 10000);
          await waitUntil(async () => {
            const res = await getArenaState(page);
            return res?.state?.status === "playing";
          }, 8000, 200);
          await sleep(600);
          await shot(page, "arena.png");
          return "both arenas visible and playing";
        },
      },
      {
        name: "F12 guest leaves arena → back in lobby",
        get page() {
          return guest;
        },
        fn: async () => {
          await guest.getByRole("button", { name: /^Leave$/ }).first().click();
          await guest.waitForURL(/\/net\/lobby\//, { timeout: 10000 });
          await visible(guest.getByRole("heading", { name: "QA Lobby", level: 1 }), 10000);
          return guest.url();
        },
      },
      {
        name: "F13 host leaves arena → back in lobby",
        page,
        fn: async () => {
          await page.getByRole("button", { name: /^Leave$/ }).first().click();
          await page.waitForURL(/\/net\/lobby\//, { timeout: 10000 });
          return page.url();
        },
      },
    ]);
    if (ctx2) {
      await ctx2.close().catch(() => {});
      ctx2 = null;
      guest = null;
    }

    // -----------------------------------------------------------------------
    // G. Friends
    // -----------------------------------------------------------------------
    await runFlow("G. Friends", [
      {
        name: "G1 /friends loads with seeded friends (Maya)",
        page,
        fn: async () => {
          await page.goto(`${BASE}/friends`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /Friends/i, level: 1 }), 15000);
          await visible(page.getByText("Maya").first(), 15000);
          return "friends page ready";
        },
      },
      {
        name: "G2 add friend by handle 'maya' → toast or friend appears",
        page,
        fn: async () => {
          const input = page.getByPlaceholder("Handle, friend code, or name (e.g. maya or MASHFORGE-XXXX)");
          await input.fill("maya");
          await page.getByRole("button", { name: "Add friend", exact: true }).click();
          await sleep(1000);
          const toastLoc = page.getByText(/Could not send request|are now friends|Friend request sent|already friends/i).first();
          let toastText = "";
          if (await toastLoc.isVisible().catch(() => false)) {
            toastText = ((await toastLoc.textContent()) || "").replace(/\s+/g, " ").trim();
          }
          await visible(page.getByText("Maya").first(), 5000);
          return toastText ? `toast: ${toastText}` : "Maya present in friends list";
        },
      },
      {
        name: "G3 accept pending friend request (if any)",
        page,
        fn: async () => {
          const accept = page.getByRole("button", { name: "Accept", exact: true }).first();
          const has = await accept.isVisible().catch(() => false);
          if (!has) return "no pending request";
          await accept.click();
          await sleep(900);
          return "accepted pending request";
        },
      },
      {
        name: "G4 select Maya → send 'hey maya' → bot reply within 6s",
        page,
        fn: async () => {
          await page.getByRole("button", { name: /Maya/ }).first().click();
          const dm = page.getByLabel("Direct message");
          await visible(dm, 5000);
          await dm.fill("hey maya");
          await dm.press("Enter");
          await visible(page.getByText("hey maya").first(), 5000);
          const reply = page.getByText(/hey! good to hear from you|yo! what's up\?|hey hey — ready to play\?/).first();
          await reply.waitFor({ state: "visible", timeout: 6000 });
          const replyText = ((await reply.textContent()) || "").trim();
          await sleep(350);
          await shot(page, "friends.png");
          return `bot replied: ${replyText}`;
        },
      },
    ]);

    // -----------------------------------------------------------------------
    // H. Settings
    // -----------------------------------------------------------------------
    await runFlow("H. Settings", [
      {
        name: "H1 /settings shows tabs",
        page,
        fn: async () => {
          await page.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /Settings/i, level: 1 }), 15000);
          for (const label of ["Profile", "Library & games", "Downloads & storage", "Voice & audio", "MashForge Net", "AI & modding", "Appearance", "About"]) {
            await visible(page.getByRole("button", { name: label, exact: true }), 5000);
          }
          return "8 tabs visible";
        },
      },
      {
        name: "H2 Library & games → Scan this PC → toast 'Library scanned'",
        page,
        fn: async () => {
          await page.getByRole("button", { name: "Library & games", exact: true }).click();
          await visible(page.getByRole("button", { name: /Scan this PC/i }), 5000);
          await page.getByRole("button", { name: /Scan this PC/i }).click();
          await visible(page.getByText("Library scanned").first(), 15000);
          return "scan toast visible";
        },
      },
      {
        name: "H3 Voice & audio → 'Microphone test'",
        page,
        fn: async () => {
          await page.getByRole("button", { name: "Voice & audio", exact: true }).click();
          await visible(page.getByText("Microphone test").first(), 5000);
          return "microphone test visible";
        },
      },
      {
        name: "H4 MashForge Net → 'Default lobby size'",
        page,
        fn: async () => {
          await page.getByRole("button", { name: "MashForge Net", exact: true }).click();
          await visible(page.getByText(/Default lobby size/i).first(), 5000);
          return "default lobby size visible";
        },
      },
      {
        name: "H5 About → 'MashForge' + screenshot",
        page,
        fn: async () => {
          await page.getByRole("button", { name: "About", exact: true }).click();
          await visible(page.getByText("MashForge").first(), 5000);
          await sleep(350);
          await shot(page, "settings.png");
          return "about visible";
        },
      },
    ]);

    // -----------------------------------------------------------------------
    // I. Real mod project workspace + AI settings
    // -----------------------------------------------------------------------
    await runFlow("I. Real mod projects", [
      {
        name: "I1 Create real Minecraft project → opens project workspace",
        page,
        fn: async () => {
          await page.goto(`${BASE}/create`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /My games/i }), 15000);
          await page.evaluate(
            async ({ installPath, executablePath }) => {
              const token = localStorage.getItem("mashforge.sessionToken") || "";
              const res = await fetch("/api/library/games/minecraft-java", {
                method: "PATCH",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({ installPath, executablePath }),
              });
              if (!res.ok) throw new Error(`configure game failed: ${res.status}`);
            },
            { installPath: mcDir, executablePath: mcLauncher },
          );
          await page.reload({ waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /My games/i }), 15000);
          await page.getByRole("button", { name: /Minecraft/ }).first().click();
          await page.locator(".create-dock-actions button.btn-primary").click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByRole("button", { name: /Create real project/i }), 10000);
          await modal.getByRole("button", { name: /Create real project/i }).click();
          await page.waitForURL(/\/projects\//, { timeout: 20000 });
          await visible(page.getByText("Project files"), 10000);
          await visible(page.getByRole("button", { name: "package/pack.mcmeta", exact: true }), 10000);
          await sleep(300);
          await shot(page, "project-workspace.png");
          return page.url();
        },
      },
      {
        name: "I2 edit package/pack.mcmeta, save, validate, and build",
        page,
        fn: async () => {
          await page.getByRole("button", { name: "package/pack.mcmeta", exact: true }).click();
          const editor = page.locator("textarea").first();
          await visible(editor, 10000);
          const before = await editor.inputValue();
          await editor.fill(`${before}\n`);
          await page.getByRole("button", { name: /^Save$/ }).click();
          await visible(page.getByText("File saved").first(), 8000);
          await page.getByRole("button", { name: /^Validate$/ }).click();
          await visible(page.getByText("Validation passed").first(), 10000);
          await page.getByRole("button", { name: /^Build$/ }).click();
          await visible(page.getByText("Build succeeded").first(), 15000);
          await sleep(250);
          await shot(page, "project-validated.png");
          return "saved, validated, built";
        },
      },
      {
        name: "I3 install, launch real game, and uninstall with backup/restore",
        page,
        fn: async () => {
          await page.getByRole("button", { name: /^Install$/ }).click();
          await visible(page.getByText("Installed", { exact: true }).first(), 15000);
          const installedFile = path.join(mcDir, "resourcepacks", "minecraft-remixed", "pack.mcmeta");
          await waitUntil(async () => fs.existsSync(installedFile), 10000);
          await page.getByRole("button", { name: /Launch game/i }).click();
          await visible(page.getByText("Game launched").first(), 15000);
          await waitUntil(async () => fs.existsSync(mcMarker), 10000);
          await page.getByRole("button", { name: /^Uninstall$/ }).click();
          await visible(page.getByText("Uninstalled").first(), 15000);
          await waitUntil(async () => !fs.existsSync(installedFile), 10000);
          return "installed, launched, uninstalled";
        },
      },
      {
        name: "I4 Mod projects tab lists the new project",
        page,
        fn: async () => {
          await page.goto(`${BASE}/create`, { waitUntil: "domcontentloaded" });
          await page.getByRole("button", { name: /Mod projects/i }).click();
          await visible(page.getByText("Minecraft Remixed").first(), 10000);
          await visible(page.getByRole("button", { name: /Open project/i }).first(), 5000);
          return "project listed";
        },
      },
      {
        name: "I5 Settings → AI & modding shows provider configuration",
        page,
        fn: async () => {
          await page.goto(`${BASE}/settings?tab=ai`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /AI providers/i }), 10000);
          await visible(page.getByRole("button", { name: /Add provider/i }), 5000);
          await visible(page.getByText(/Allow shell commands/i), 5000);
          await sleep(250);
          await shot(page, "settings-ai.png");
          return "AI settings visible";
        },
      },
    ]);

    // -----------------------------------------------------------------------
    // J. Universal game library, upload workflow, and Agent Manager
    // -----------------------------------------------------------------------
    await runFlow("J. Game library, uploads, and BYOA", [
      {
        name: "J1 Game Library loads launchers and adds a manual game",
        page,
        fn: async () => {
          await page.goto(`${BASE}/games`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Game Library", exact: true }), 15000);
          await visible(page.getByText("Steam").first(), 10000);
          await visible(page.getByText("Epic Games Launcher").first(), 10000);
          await page.getByRole("button", { name: /Add game manually/i }).click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText(/Add a game manually/i), 5000);
          await modal.getByRole("textbox", { name: "Game name" }).fill("QA Manual Game");
          await modal.getByRole("textbox", { name: /Install folder/i }).fill(path.join(mcDir, "manual-game"));
          await modal.getByRole("button", { name: /^Add game$/ }).click();
          await visible(page.getByText("QA Manual Game").first(), 10000);
          await sleep(300);
          await shot(page, "game-library.png");
          return "manual game added and visible in Game Library";
        },
      },
      {
        name: "J2 Upload a Minecraft resource pack zip, preview it, and import as a project",
        page,
        fn: async () => {
          const zipPath = path.join(mcDir, "qa-upload-pack.zip");
          const zip = new AdmZip();
          zip.addFile("pack.mcmeta", Buffer.from(JSON.stringify({ pack: { pack_format: 15, description: "QA Upload Pack" } }), "utf8"));
          zip.addFile("pack.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nH0AAAAASUVORK5CYII=", "base64"));
          zip.addFile("assets/minecraft/lang/en_us.json", Buffer.from(JSON.stringify({ "item.minecraft.diamond": "QA Upload Crystal" }), "utf8"));
          zip.writeZip(zipPath);
          await page.goto(`${BASE}/upload?game=minecraft-java`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Upload & Import", exact: true }), 15000);
          await page.locator('input[type="file"]').first().setInputFiles(zipPath);
          await visible(page.getByText("Import preview").first(), 15000);
          await visible(page.getByText("Supported", { exact: true }).first(), 10000);
          await visible(page.getByText("Archive inspection preview").first(), 10000);
          await visible(page.getByText("pack.mcmeta").first(), 10000);
          await sleep(300);
          await shot(page, "upload-preview.png");
          await page.getByRole("button", { name: /Import as mod project/i }).click();
          await page.waitForURL(/\/projects\//, { timeout: 20000 });
          await visible(page.getByText("Project files").first(), 10000);
          await visible(page.getByRole("button", { name: /Upload files/i }).first(), 5000);
          return page.url();
        },
      },
      {
        name: "J3 Project workspace Upload files opens the upload page for that project",
        page,
        fn: async () => {
          await page.getByRole("button", { name: /Upload files/i }).first().click();
          await page.waitForURL(/\/upload\?project=/, { timeout: 10000 });
          await visible(page.getByRole("heading", { name: "Upload & Import", exact: true }), 10000);
          return page.url();
        },
      },
      {
        name: "J4 Agent Manager shows built-in agent, detected CLIs, and add-agent form",
        page,
        fn: async () => {
          await page.goto(`${BASE}/agents`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Agent Manager", exact: true }), 15000);
          await visible(page.getByText(/MashForge built-in agent/i).first(), 10000);
          await visible(page.getByText("Detected on this PC").first(), 10000);
          await visible(page.getByText("Codex CLI").first(), 10000);
          await page.getByRole("button", { name: /Add external agent/i }).first().click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText(/Add external agent/i), 5000);
          await visible(modal.getByText(/Arguments template/i), 5000);
          await modal.getByRole("button", { name: /^Cancel$/ }).click();
          await sleep(300);
          await shot(page, "agents.png");
          return "Agent Manager visible with detected agents";
        },
      },
      {
        name: "J5 Settings AI tab links to Agent Manager",
        page,
        fn: async () => {
          await page.goto(`${BASE}/settings?tab=ai`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("button", { name: /Open Agent Manager/i }), 10000);
          await page.getByRole("button", { name: /Open Agent Manager/i }).click();
          await page.waitForURL(/\/agents/, { timeout: 10000 });
          await visible(page.getByRole("heading", { name: "Agent Manager", exact: true }), 10000);
          return page.url();
        },
      },
    ]);

    // -----------------------------------------------------------------------
    // K. MashForge 1.2 — Mod Manager, catalog, multi-agent, workspace, collab
    // -----------------------------------------------------------------------
    await runFlow("K. MashForge 1.2 mod management and collaboration", [
      {
        name: "K1 Mod Manager loads projects, status, and load order",
        page,
        fn: async () => {
          await page.goto(`${BASE}/mods`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Mod Manager", exact: true }), 15000);
          await visible(page.getByText("Minecraft Remixed").first(), 10000);
          await visible(page.getByText("Load order").first(), 10000);
          await visible(page.getByText("Dependency graph").first(), 10000);
          await sleep(300);
          await shot(page, "mod-manager.png");
          return "Mod Manager visible with project status and load order";
        },
      },
      {
        name: "K2 Mod Catalog publishes the Minecraft project and shows the listing",
        page,
        fn: async () => {
          await page.goto(`${BASE}/mod-catalog`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Mod Catalog", exact: true }), 15000);
          await page.getByRole("button", { name: /Publish a project/i }).click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText(/Publish a project/i), 5000);
          await modal.locator("select").first().selectOption({ label: "Minecraft Remixed · minecraft-java" });
          await modal.getByRole("textbox", { name: "Listing name" }).fill("QA Catalog Pack");
          await modal.getByRole("textbox", { name: "Mod version" }).fill("1.0.0");
          await modal.getByRole("textbox", { name: "Description" }).fill("E2E catalog listing");
          await modal.getByRole("button", { name: /^Publish$/ }).click();
          await visible(page.getByText("Published to Mod Catalog").first(), 15000);
          const detail = page.getByRole("dialog");
          await visible(detail.getByText("QA Catalog Pack").first(), 10000);
          await detail.getByRole("button", { name: /^Close$/ }).last().click();
          await visible(page.getByText("QA Catalog Pack").first(), 10000);
          await sleep(300);
          await shot(page, "mod-catalog.png");
          return "catalog listing published and visible";
        },
      },
      {
        name: "K3 Multi-Agent creates an isolated orchestration, accepts tasks, and merges",
        page,
        fn: async () => {
          const agentScript = path.join(QA_ROOT, "e2e-agent.mjs");
          fs.writeFileSync(
            agentScript,
            `import fs from "node:fs";
const prompt = process.argv[2] || "";
fs.mkdirSync("package", { recursive: true });
if (prompt.includes("Inspect and plan")) fs.writeFileSync("package/e2e-plan.txt", "plan");
else if (prompt.includes("Implement changes")) fs.writeFileSync("package/e2e-agent.txt", "implemented");
else fs.writeFileSync("package/e2e-validate.txt", "validated");
console.log("e2e agent done");
`,
            "utf8",
          );
          const agentId = await page.evaluate(
            async ({ nodePath, scriptPath }) => {
              const token = localStorage.getItem("mashforge.sessionToken") || "";
              const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
              const created = await fetch("/api/agents", {
                method: "POST",
                headers,
                body: JSON.stringify({
                  kind: "custom",
                  name: "E2E Fake Agent",
                  executable: nodePath,
                  argsTemplate: [scriptPath, "{prompt}"],
                  instructionStyle: "agents-md",
                  capabilities: { toolCalling: false },
                }),
              });
              if (!created.ok) throw new Error(`create agent failed: ${created.status}`);
              const agent = (await created.json()).agent;
              const approved = await fetch(`/api/agents/${agent.id}/approve`, {
                method: "POST",
                headers,
                body: JSON.stringify({ fileAccess: true, shell: true }),
              });
              if (!approved.ok) throw new Error(`approve agent failed: ${approved.status}`);
              return agent.id;
            },
            { nodePath: process.execPath, scriptPath: agentScript },
          );
          await page.goto(`${BASE}/multi-agent`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Multi-Agent", exact: true }), 15000);
          await visible(page.getByText("New orchestration").first(), 10000);
          await page.locator("select").first().selectOption({ label: "Minecraft Remixed · minecraft-java" });
          await page.getByRole("textbox", { name: /Title \(optional\)/i }).fill("E2E orchestration");
          await page.getByRole("textbox", { name: /What should the agents do/i }).fill("Run E2E multi-agent tasks");
          await page.getByRole("button", { name: /Start orchestration/i }).click();
          await visible(page.getByRole("button", { name: /^Accept$/ }).first(), 25000);
          for (let i = 0; i < 3; i += 1) {
            const accept = page.getByRole("button", { name: /^Accept$/ }).first();
            await visible(accept, 10000);
            await accept.click();
            await sleep(350);
          }
          await page.getByRole("button", { name: /Merge accepted files/i }).click();
          await visible(page.getByText("Changes merged").first(), 15000);
          await sleep(400);
          await shot(page, "multi-agent.png");
          return `orchestration merged with agent ${agentId}`;
        },
      },
      {
        name: "K4 Game Workspace shows compatibility, projects, and load order",
        page,
        fn: async () => {
          await page.goto(`${BASE}/games/minecraft-java`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Minecraft: Java Edition", exact: true }), 15000);
          await visible(page.getByText("Compatibility").first(), 10000);
          await visible(page.getByText("Projects").first(), 10000);
          await visible(page.getByText("Minecraft Remixed").first(), 10000);
          await sleep(300);
          await shot(page, "game-workspace.png");
          return "Game Workspace visible";
        },
      },
      {
        name: "K5 Collaboration: host invites guest, guest proposes, host approves and applies",
        page,
        fn: async () => {
          const projectId = await page.evaluate(async () => {
            const token = localStorage.getItem("mashforge.sessionToken") || "";
            const res = await fetch("/api/projects", { headers: { Authorization: `Bearer ${token}` } });
            const data = await res.json();
            return data.projects.find((project) => project.name === "Minecraft Remixed")?.id || "";
          });
          if (!projectId) throw new Error("Minecraft Remixed project not found");
          const projectUrl = `${BASE}/projects/${projectId}`;
          await page.goto(projectUrl, { waitUntil: "domcontentloaded" });
          await page.getByRole("button", { name: /Collaborate/i }).click();
          await page.getByText("Loading collaboration session…").waitFor({ state: "hidden", timeout: 10000 }).catch(() => {});
          const start = page.getByRole("button", { name: /Start collaboration/i });
          if (await start.count()) {
            await start.click();
            await visible(page.getByText("Invite by handle").first(), 10000);
          }
          await page.getByRole("textbox", { name: "Invite by handle" }).fill("qaguest");
          await page.getByRole("button", { name: /^Invite$/ }).click();
          await visible(page.getByText("QA Guest").first(), 10000);

          if (!guest) {
            if (!guestProfileId || !guestSessionToken) throw new Error("QA Guest profile/session is not available");
            ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
            await ctx2.addInitScript(({ id, token }) => {
              try {
                localStorage.setItem("mashforge.profileId", id);
                localStorage.setItem("mashforge.sessionToken", token);
              } catch {}
            }, { id: guestProfileId, token: guestSessionToken });
            guest = await ctx2.newPage();
            guest.setDefaultTimeout(DEFAULT_TIMEOUT);
            guestErrors.push(...attachDiagnostics(guest, "guest"));
          }
          await guest.goto(projectUrl, { waitUntil: "domcontentloaded" });
          await visible(guest.getByText("New proposal").first(), 15000);
          await guest.getByRole("textbox", { name: "Title" }).fill("E2E guest proposal");
          await guest.getByRole("textbox", { name: "File path" }).fill("package/e2e-guest.txt");
          await guest.getByRole("textbox", { name: "Content" }).fill("from guest");
          await guest.getByRole("button", { name: /Submit proposal/i }).click();
          await visible(guest.getByText("E2E guest proposal").first(), 10000);

          await page.reload({ waitUntil: "domcontentloaded" });
          await page.getByRole("button", { name: /Collaborate/i }).click();
          await visible(page.getByText("E2E guest proposal").first(), 10000);
          await page.getByRole("button", { name: /^Approve$/ }).click();
          await visible(page.getByText("Proposal approved").first(), 10000);
          await page.getByRole("button", { name: /^Apply$/ }).click();
          await visible(page.getByText("Proposal applied").first(), 10000);
          await sleep(300);
          await shot(page, "collaboration.png");
          return "guest proposal approved and applied";
        },
      },
    ]);

    // -----------------------------------------------------------------------
    // L. MashForge 1.3 — Copy to Agent, verification, templates, metadata
    // -----------------------------------------------------------------------
    await runFlow("L. MashForge 1.3 Copy to Agent, verification, and templates", [
      {
        name: "L1 Copy to Agent creates a portable package with roles and plain instructions",
        page,
        fn: async () => {
          await page.goto(`${BASE}/agent-bridge`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /Copy to Agent/i }).first(), 15000);
          await visible(page.getByText("New Copy to Agent task").first(), 10000);
          await page.locator(".v13-bridge-layout select").first().selectOption({ label: "Minecraft Remixed · minecraft-java" });
          await page.locator(".v13-role-card").filter({ hasText: "Tester" }).click();
          await page.locator(".v13-bridge-layout textarea").first().fill("Add a tester note file and report what you checked.");
          await page.getByRole("button", { name: /Create package/i }).click();
          await visible(page.getByText("Package files").first(), 15000);
          await visible(page.getByText("START-HERE.md").first(), 10000);
          await visible(page.getByText("TASK.md").first(), 10000);
          await visible(page.getByText(/You do not need MashForge/i).first(), 10000);
          await visible(page.getByRole("button", { name: /Download package/i }).first(), 5000);
          await waitUntil(async () => page.url().includes("task="), 10000);
          await sleep(300);
          await shot(page, "agent-bridge.png");
          return page.url();
        },
      },
      {
        name: "L2 Copy to Agent import preview, selective accept, and rollback",
        page,
        fn: async () => {
          const projectId = await page.evaluate(async () => {
            const token = localStorage.getItem("mashforge.sessionToken") || "";
            const res = await fetch("/api/projects", { headers: { Authorization: `Bearer ${token}` } });
            const data = await res.json();
            return data.projects.find((project) => project.name === "Minecraft Remixed")?.id || "";
          });
          if (!projectId) throw new Error("Minecraft Remixed project not found");
          const zipPath = path.join(QA_ROOT, "e2e-bridge-result.zip");
          const zip = new AdmZip();
          zip.addFile("project/package/agent-bridge-e2e.txt", Buffer.from("from e2e agent", "utf8"));
          zip.addFile("AGENT-REPORT.md", Buffer.from("# E2E agent report\n\nAdded agent-bridge-e2e.txt. Build not run.\n", "utf8"));
          zip.addFile("mashforge-result.json", Buffer.from(JSON.stringify({ summary: "E2E bridge summary", verification: "not tested" }), "utf8"));
          zip.writeZip(zipPath);
          await page.locator(".v13-import-box input[type='file']").first().setInputFiles(zipPath);
          await visible(page.getByText("Import preview").first(), 15000);
          const importFile = page.locator(".v13-import-file").filter({ hasText: "agent-bridge-e2e.txt" }).first();
          await visible(importFile, 10000);
          await visible(importFile.getByText("added", { exact: true }), 10000);
          await sleep(300);
          await shot(page, "agent-bridge-import.png");
          await page.getByRole("button", { name: /Accept selected \(1\)/i }).click();
          await visible(page.getByText(/Import accepted|Selected files imported/i).first(), 15000);
          const content = await page.evaluate(
            async ({ projectId }) => {
              const token = localStorage.getItem("mashforge.sessionToken") || "";
              const res = await fetch(`/api/projects/${projectId}/files?path=package/agent-bridge-e2e.txt`, { headers: { Authorization: `Bearer ${token}` } });
              if (!res.ok) return null;
              return (await res.json()).content;
            },
            { projectId },
          );
          if (content !== "from e2e agent") throw new Error(`accepted file content mismatch: ${content}`);
          page.once("dialog", (dialog) => dialog.accept());
          await page.getByRole("button", { name: /Roll back import/i }).click();
          await visible(page.getByText("Import rolled back").first(), 15000);
          const afterRollback = await page.evaluate(
            async ({ projectId }) => {
              const token = localStorage.getItem("mashforge.sessionToken") || "";
              const res = await fetch(`/api/projects/${projectId}/files?path=package/agent-bridge-e2e.txt`, { headers: { Authorization: `Bearer ${token}` } });
              return res.status;
            },
            { projectId },
          );
          if (afterRollback !== 404) throw new Error(`expected 404 after rollback, got ${afterRollback}`);
          return "previewed, accepted, verified, rolled back";
        },
      },
      {
        name: "L3 Project Verify tab runs verification and records manual in-game verification",
        page,
        fn: async () => {
          const projectId = await page.evaluate(async () => {
            const token = localStorage.getItem("mashforge.sessionToken") || "";
            const res = await fetch("/api/projects", { headers: { Authorization: `Bearer ${token}` } });
            const data = await res.json();
            return data.projects.find((project) => project.name === "Minecraft Remixed")?.id || "";
          });
          if (!projectId) throw new Error("Minecraft Remixed project not found");
          await page.goto(`${BASE}/projects/${projectId}`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /Minecraft Remixed/i }).first(), 15000);
          await page.getByRole("button", { name: /^Verify$/ }).click();
          await visible(page.getByRole("heading", { name: /Verification workflow/i }), 10000);
          await page.getByRole("button", { name: /Run verification/i }).click();
          await visible(page.getByText("Latest report").first(), 20000);
          await visible(page.getByText("Build verified").first(), 10000);
          await visible(page.getByText("In-game behavior not tested").first(), 10000);
          await page.locator(".v13-verify-layout textarea").first().fill("Enabled the pack in Minecraft and saw the renamed item.");
          await page.getByPlaceholder(/Screenshot filename/i).fill("e2e screenshot");
          await page.getByRole("button", { name: /Save manual verification/i }).click();
          await visible(page.getByText("Manual verification recorded").first(), 15000);
          await visible(page.getByText("In-game behavior verified").first(), 10000);
          await sleep(300);
          await shot(page, "project-verify.png");
          return "verification report + manual behavior recorded";
        },
      },
      {
        name: "L4 Project details modal saves metadata and lifecycle history shows the update",
        page,
        fn: async () => {
          const projectId = await page.evaluate(async () => {
            const token = localStorage.getItem("mashforge.sessionToken") || "";
            const res = await fetch("/api/projects", { headers: { Authorization: `Bearer ${token}` } });
            const data = await res.json();
            return data.projects.find((project) => project.name === "Minecraft Remixed")?.id || "";
          });
          await page.getByRole("button", { name: /Edit details/i }).click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText(/Edit project details/i), 5000);
          await modal.getByLabel("Version", { exact: true }).fill("1.3.0-e2e");
          await modal.getByLabel("License", { exact: true }).fill("MIT");
          await modal.getByLabel("Source URL", { exact: true }).fill("https://example.com/e2e-mod");
          await modal.getByLabel("Changelog", { exact: true }).fill("E2E changelog for 1.3.0");
          await modal.getByLabel(/Tags/).fill("e2e, qa");
          await sleep(250);
          await shot(page, "project-details.png");
          await modal.getByRole("button", { name: /Save details/i }).click();
          await visible(page.getByText("Project details saved").first(), 15000);
          const project = await page.evaluate(
            async ({ projectId }) => {
              const token = localStorage.getItem("mashforge.sessionToken") || "";
              const res = await fetch(`/api/projects/${projectId}`, { headers: { Authorization: `Bearer ${token}` } });
              return (await res.json()).project;
            },
            { projectId },
          );
          if (project.version !== "1.3.0-e2e" || project.license !== "MIT" || project.sourceUrl !== "https://example.com/e2e-mod") {
            throw new Error(`metadata not saved: ${JSON.stringify({ version: project.version, license: project.license, sourceUrl: project.sourceUrl })}`);
          }
          await page.getByRole("button", { name: /History/ }).first().click();
          await visible(page.getByText("Lifecycle events").first(), 10000);
          await visible(page.getByText("Project metadata updated").first(), 10000);
          return "metadata saved and lifecycle event visible";
        },
      },
      {
        name: "L5 Create page shows templates and creates a Minecraft data pack project",
        page,
        fn: async () => {
          await page.goto(`${BASE}/create`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /My games/i }), 15000);
          await page.getByRole("button", { name: /Minecraft/ }).first().click();
          await page.locator(".create-dock-actions button.btn-primary").click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText("Project template").first(), 10000);
          await visible(modal.getByText("Minecraft data pack").first(), 10000);
          await modal.locator(".v13-template-card").filter({ hasText: "Minecraft data pack" }).click();
          await modal.getByLabel("Mashup name").fill("E2E Data Pack");
          await sleep(250);
          await shot(page, "create-templates.png");
          await modal.getByRole("button", { name: /Create real project/i }).click();
          await page.waitForURL(/\/projects\//, { timeout: 20000 });
          await visible(page.getByText("Project files").first(), 10000);
          const project = await page.evaluate(async () => {
            const token = localStorage.getItem("mashforge.sessionToken") || "";
            const res = await fetch("/api/projects", { headers: { Authorization: `Bearer ${token}` } });
            const data = await res.json();
            return data.projects.find((item) => item.name === "E2E Data Pack") || null;
          });
          if (!project) throw new Error("E2E Data Pack project not found");
          if (project.templateId !== "minecraft-data-pack" || project.modType !== "data-pack") {
            throw new Error(`unexpected template: ${project.templateId} / ${project.modType}`);
          }
          if (!project.files.some((file) => file.path === "package/data/minecraft/tags/function/load.json")) {
            throw new Error("data pack scaffold file missing");
          }
          return `${project.name} · ${project.templateId}`;
        },
      },
      {
        name: "L6 Multi-Agent Copy to Agent mode creates packages and imports a result for review and merge",
        page,
        fn: async () => {
          await page.goto(`${BASE}/multi-agent`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Multi-Agent", exact: true }), 15000);
          await page.locator("select").first().selectOption({ label: "E2E Data Pack · minecraft-java" });
          await page.getByRole("textbox", { name: /Title \(optional\)/i }).fill("E2E Copy Orchestration");
          await page.getByRole("textbox", { name: /What should the agents do/i }).fill("Add a copy-to-agent file.");
          await page.getByRole("button", { name: /Copy to Agent \(no install\)/i }).click();
          await page.getByRole("button", { name: /Start orchestration/i }).click();
          await visible(page.getByText("Orchestration started").first(), 15000);
          const openBridge = page.getByRole("button", { name: /Open Copy to Agent/i }).first();
          await visible(openBridge, 15000);
          await sleep(300);
          await shot(page, "multi-agent-copy.png");
          await openBridge.click();
          await page.waitForURL(/\/agent-bridge\?project=.*task=/, { timeout: 15000 });
          await visible(page.getByText("Package files").first(), 15000);
          await visible(page.getByText("START-HERE.md").first(), 10000);
          await sleep(250);
          await shot(page, "multi-agent-bridge.png");
          const zipPath = path.join(QA_ROOT, "e2e-orchestration-result.zip");
          const zip = new AdmZip();
          zip.addFile("project/package/orchestration-e2e.txt", Buffer.from("from orchestration agent", "utf8"));
          zip.addFile("AGENT-REPORT.md", Buffer.from("Added orchestration-e2e.txt.\n", "utf8"));
          zip.writeZip(zipPath);
          await page.locator(".v13-import-box input[type='file']").first().setInputFiles(zipPath);
          await visible(page.getByText("Import preview").first(), 15000);
          await visible(page.locator(".v13-import-file").filter({ hasText: "orchestration-e2e.txt" }).first(), 10000);
          await page.getByRole("button", { name: /Accept selected \(1\)/i }).click();
          await visible(page.getByText(/Import accepted|Selected files imported/i).first(), 15000);
          await page.goto(`${BASE}/multi-agent`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Multi-Agent", exact: true }), 15000);
          await page.locator(".v12-orch-row").filter({ hasText: "E2E Copy Orchestration" }).click();
          const accept = page.getByRole("button", { name: /^Accept$/ }).first();
          await visible(accept, 15000);
          await accept.click();
          await visible(page.getByText("Task accepted").first(), 10000);
          await page.getByRole("button", { name: /Merge accepted files/i }).click();
          await visible(page.getByText("Changes merged").first(), 15000);
          const content = await page.evaluate(async () => {
            const token = localStorage.getItem("mashforge.sessionToken") || "";
            const projectsRes = await fetch("/api/projects", { headers: { Authorization: `Bearer ${token}` } });
            const projects = (await projectsRes.json()).projects;
            const project = projects.find((item) => item.name === "E2E Data Pack");
            if (!project) return null;
            const res = await fetch(`/api/projects/${project.id}/files?path=package/orchestration-e2e.txt`, { headers: { Authorization: `Bearer ${token}` } });
            if (!res.ok) return null;
            return (await res.json()).content;
          });
          if (content !== "from orchestration agent") throw new Error(`merged file content mismatch: ${content}`);
          await sleep(300);
          await shot(page, "multi-agent-merged.png");
          return "copy-to-agent orchestration imported, accepted, and merged";
        },
      },
      {
        name: "L7 Settings AI shows LM Studio, fallback, role, and workspace access controls; Agents shows Copy to Agent",
        page,
        fn: async () => {
          await page.goto(`${BASE}/settings?tab=ai`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: /AI providers/i }), 10000);
          await visible(page.getByText("Explicit fallback provider").first(), 10000);
          await visible(page.getByText("Default agent role").first(), 10000);
          await visible(page.getByText("Workspace access").first(), 10000);
          const lmStudio = await page.locator("#ai-kind option[value='lmstudio']").count();
          if (lmStudio === 0) throw new Error("LM Studio provider option missing");
          await sleep(250);
          await shot(page, "settings-ai-13.png");
          await page.goto(`${BASE}/agents`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Agent Manager", exact: true }), 15000);
          await visible(page.getByText("No installation required").first(), 10000);
          await visible(page.getByRole("button", { name: /Open Copy to Agent/i }).first(), 5000);
          await sleep(250);
          await shot(page, "agents-copy.png");
          return "AI 1.3 controls and Copy to Agent card visible";
        },
      },
      {
        name: "L8 Mod Catalog publishes metadata and verifies the archive hash",
        page,
        fn: async () => {
          await page.goto(`${BASE}/mod-catalog`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Mod Catalog", exact: true }), 15000);
          await page.getByRole("button", { name: /Publish a project/i }).click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText(/Publish a project/i), 5000);
          await modal.locator("select").first().selectOption({ label: "E2E Data Pack · minecraft-java" });
          await modal.getByRole("textbox", { name: "Listing name" }).fill("E2E Verified Pack");
          await modal.getByRole("textbox", { name: "Mod version" }).fill("1.0.0");
          await modal.getByRole("textbox", { name: "Description" }).fill("E2E verified listing");
          await modal.getByLabel("License", { exact: true }).fill("MIT");
          await modal.getByLabel("Source URL", { exact: true }).fill("https://example.com/e2e-verified");
          await modal.getByLabel("Release notes", { exact: true }).fill("E2E release notes");
          await modal.getByRole("button", { name: /^Publish$/ }).click();
          await visible(page.getByText("Published to Mod Catalog").first(), 15000);
          const detail = page.getByRole("dialog");
          await visible(detail.getByText("E2E Verified Pack").first(), 10000);
          await detail.getByRole("button", { name: /Verify archive hash/i }).click();
          await visible(detail.getByText("Archive matches the published SHA-256").first(), 10000);
          await sleep(250);
          await shot(page, "mod-catalog-verified.png");
          await detail.getByRole("button", { name: /^Close$/ }).last().click();
          return "metadata published and archive hash verified";
        },
      },
      {
        name: "L9 Game Workspace shows creation templates and the new project template modal",
        page,
        fn: async () => {
          await page.goto(`${BASE}/games/minecraft-java`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Minecraft: Java Edition", exact: true }), 15000);
          await visible(page.getByText("Creation templates").first(), 10000);
          await visible(page.getByText("Minecraft data pack").first(), 10000);
          await page.getByRole("button", { name: /New mod project/i }).click();
          const modal = page.getByRole("dialog");
          await visible(modal.getByText("Template", { exact: true }).first(), 5000);
          await visible(modal.getByText("Minecraft data pack").first(), 5000);
          await sleep(250);
          await shot(page, "game-workspace-templates.png");
          await modal.getByRole("button", { name: /^Cancel$/ }).click();
          return "creation templates visible";
        },
      },
      {
        name: "L10 Mod Manager shows verification status and Verify action",
        page,
        fn: async () => {
          await page.goto(`${BASE}/mods`, { waitUntil: "domcontentloaded" });
          await visible(page.getByRole("heading", { name: "Mod Manager", exact: true }), 15000);
          await visible(page.getByText("Minecraft Remixed").first(), 10000);
          await visible(page.getByText(/verification:/i).first(), 10000);
          const verify = page.getByRole("button", { name: /^Verify$/ }).first();
          await visible(verify, 5000);
          await verify.click();
          await visible(page.getByText(/Verification (partial|verified|blocked|failed)/i).first(), 15000);
          await sleep(250);
          await shot(page, "mod-manager-13.png");
          return "verification status and Verify action visible";
        },
      },
    ]);
  } finally {
    if (ctx2) await ctx2.close().catch(() => {});
    await ctx.close().catch(() => {});
    await browser.close().catch(() => {});
    fs.rmSync(mcDir, { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------
  const allErrors = [...hostErrors, ...guestErrors];
  const pageErrors = allErrors.filter((e) => e.kind === "pageerror");
  const consoleErrors = allErrors.filter((e) => e.kind === "console");

  console.log("\n== Console / page errors ==");
  if (allErrors.length === 0) {
    console.log("none");
  } else {
    const grouped = new Map();
    for (const e of allErrors) {
      const key = `[${e.label}] ${e.kind}: ${e.text}`;
      grouped.set(key, (grouped.get(key) || 0) + 1);
    }
    for (const [key, count] of grouped) {
      console.log(`  ${count > 1 ? `(${count}x) ` : ""}${key}`);
    }
  }

  if (serverLog.exited) {
    console.log("\n== Server exited during run ==");
    printServerLogs();
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok && !r.skipped);
  const skipped = results.filter((r) => r.skipped);
  console.log("\n== Summary ==");
  console.log(`steps: ${passed} passed, ${failed.length} failed, ${skipped.length} skipped (${results.length} total)`);
  console.log(`console errors: ${consoleErrors.length}, page errors: ${pageErrors.length}`);
  if (failed.length) {
    console.log("failed steps:");
    for (const f of failed) console.log(`  - ${f.name}: ${f.error}`);
  }
  if (skipped.length) {
    console.log("skipped steps:");
    for (const s of skipped) console.log(`  - ${s.name}`);
  }
  console.log(`screenshots: ${SHOTS_DIR}`);

  const expectedShots = [
    "onboarding.png",
    "discover.png",
    "detail.png",
    "playflow.png",
    "arena.png",
    "library.png",
    "create.png",
    "instructions.png",
    "net.png",
    "lobby.png",
    "friends.png",
    "settings.png",
    "project-workspace.png",
    "project-validated.png",
    "settings-ai.png",
    "game-library.png",
    "upload-preview.png",
    "agents.png",
    "mod-manager.png",
    "mod-catalog.png",
    "multi-agent.png",
    "game-workspace.png",
    "collaboration.png",
    "agent-bridge.png",
    "agent-bridge-import.png",
    "project-verify.png",
    "project-details.png",
    "create-templates.png",
    "multi-agent-copy.png",
    "multi-agent-bridge.png",
    "multi-agent-merged.png",
    "settings-ai-13.png",
    "agents-copy.png",
    "mod-catalog-verified.png",
    "game-workspace-templates.png",
    "mod-manager-13.png",
  ];
  const missingShots = expectedShots.filter((f) => !fs.existsSync(path.join(SHOTS_DIR, f)));
  if (missingShots.length) console.log(`missing screenshots: ${missingShots.join(", ")}`);

  killServer();
  await sleep(300);

  const exitCode = failedRequired > 0 || pageErrors.length > 0 || missingShots.length > 0 ? 1 : 0;
  process.exit(exitCode);
}

main().catch((err) => {
  console.error("[e2e] fatal:", err);
  printServerLogs();
  killServer();
  process.exit(1);
});
