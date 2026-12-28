import crypto from "node:crypto";
import type { CreateInstructions, Game, Mashup, Profile, Recipe, RecipeStep } from "../shared/types";
import { nowIso } from "./http";

export interface InstructionsInput {
  profile: Profile;
  mode: "mod" | "mash";
  games: Game[];
  brief?: string;
  sourceMashup?: Mashup | null;
}

export interface DraftInput {
  profile: Profile;
  slug: string;
  title: string;
  tagline: string;
  brief: string;
  games: Game[];
  remixOf?: string | null;
  cover?: string | null;
  sourceMashup?: Mashup | null;
}

const RECIPE_SCHEMA = `{
  "steps": [
    { "id": "check", "label": "Checking game files", "detail": "Verifying required games are installed", "durationMs": 4000 },
    { "id": "download", "label": "Grabbing files", "detail": "Fetching the mashup package", "durationMs": 14000 },
    { "id": "apply", "label": "Applying recipe", "detail": "Backing up originals and applying reversible overrides", "durationMs": 20000 },
    { "id": "verify", "label": "Setting things up", "detail": "Wiring controls, audio, and MashForge Net session", "durationMs": 9000 },
    { "id": "launch", "label": "Ready to play", "detail": "Mashup installed — launch from your Library", "durationMs": 3000 }
  ],
  "files": [
    { "path": "mashup/recipe.json", "sizeBytes": 4096 },
    { "path": "mashup/overrides/config.json", "sizeBytes": 16384 }
  ],
  "sizeBytes": 524288000,
  "firstLaunch": null,
  "needs": [{ "slug": "game-slug", "version": null }],
  "mode": "mash"
}`;

function gameLine(game: Game): string {
  const installed = game.installed
    ? `installed at \`${game.installPath || "Demo library"}\` (source: ${game.source || "catalog"})`
    : "not detected locally — ask the player to install it or set the path in Library → Games";
  const steam = game.steamAppId ? ` · Steam App ID ${game.steamAppId}` : "";
  return `- **${game.name}** (\`${game.slug}\`, short name “${game.shortName || game.name}”)${steam} — ${installed}`;
}

function remixSection(source: Mashup | null | undefined): string {
  if (!source) return "";
  const steps = source.recipe.steps.map((step) => `  - ${step.label} — ${step.detail}`).join("\n");
  return [
    "## Remix source",
    `This mashup is a remix of **${source.title}** (\`${source.slug}\`, v${source.version}) by ${source.creator.name} (@${source.creator.handle}).`,
    "",
    `> ${source.tagline}`,
    "",
    source.description,
    "",
    "Original recipe steps:",
    steps || "  - (none)",
    "",
    "Keep the core loop that made the original fun, credit the original creator in your README, and clearly describe what you changed in the tagline and brief.",
    "",
  ].join("\n");
}

export function buildCreateInstructions(input: InstructionsInput): CreateInstructions {
  const { profile, mode, games, sourceMashup } = input;
  const modeLabel = mode === "mod" ? "Mod with AI" : "Mash with AI";
  const gameNames = games.map((game) => game.name).join(" + ");
  const brief = (input.brief ?? "").trim();
  const suggestedTitle =
    mode === "mod"
      ? `${games[0]?.shortName || games[0]?.name || "Game"}: Enhanced Edition`
      : `${games[0]?.shortName || games[0]?.name || "Game"} × ${games[1]?.shortName || games[1]?.name || "Game"}`;
  const needs = games.map((game) => ({ slug: game.slug, version: null }));
  const schemaExample = RECIPE_SCHEMA.replace(
    `[{ "slug": "game-slug", "version": null }]`,
    JSON.stringify(needs),
  ).replace(`"mode": "mash"`, `"mode": "${mode}"`);

  const lines: string[] = [];
  lines.push(`# MashForge — Create with AI (${modeLabel})`);
  lines.push("");
  lines.push(
    `You are building a playable MashForge ${mode === "mod" ? "mod" : "mashup"} that ${mode === "mod" ? "enhances" : "combines"} ${gameNames}.`,
  );
  lines.push("MashForge installs recipes into a reversible staging folder and launches a built-in MashForge Arena session themed around the result, so your deliverable is a complete, self-contained recipe plus polished store copy.");
  lines.push("");
  lines.push(`- **Creator:** ${profile.name} (@${profile.handle})`);
  lines.push(`- **Mode:** ${modeLabel} (${mode === "mod" ? "one game, enhanced with new systems and content" : "two games merged into one seamless experience"})`);
  lines.push(`- **Suggested title:** ${suggestedTitle}`);
  lines.push(`- **Games:** ${games.map((game) => `${game.name} (\`${game.slug}\`)`).join(", ")}`);
  lines.push("");
  lines.push("## Player brief");
  lines.push(brief || "No extra brief was provided. Use your best judgement: pick a clear, surprising hook that makes the combination feel obvious in hindsight, and keep the scope tight enough to test end-to-end.");
  lines.push("");
  lines.push("## Game files & install paths");
  for (const game of games) lines.push(gameLine(game));
  lines.push("");
  lines.push(remixSection(sourceMashup));
  lines.push("## What to build");
  lines.push(
    mode === "mod"
      ? `1. **Core mod:** design a cohesive set of changes for ${games[0]?.name} — new items, quests, balance passes, UI tweaks, or quality-of-life systems — that fit the player brief.`
      : `1. **Core mashup:** blend the defining mechanics of ${games[0]?.name} and ${games[1]?.name} into one loop. Decide what each game contributes (world, combat, progression, art direction, audio) and document the rules.`,
  );
  lines.push("2. **Reversible recipe:** every change must live inside the mashup staging folder (`files/` overrides, scripts, configs). Never overwrite original game files in place; back up and restore cleanly on uninstall.");
  lines.push("3. **Install steps:** produce 5–7 recipe steps with short, player-friendly labels (for example “Checking game files”, “Grabbing files”, “Applying recipe”, “Setting things up”, “Ready to play”) and realistic durations. MashForge scales durations down during install, so relative weights matter more than absolute time.");
  lines.push("4. **File manifest:** list every staged file in `recipe.files` with a realistic `sizeBytes`, and make `recipe.sizeBytes` equal the total package size.");
  lines.push("5. **Multiplayer:** if the mashup supports MashForge Net, set `multiplayer` to `{ \"maxPlayers\": 2–16, \"connects\": true, \"publicRooms\": true }` and make sure a shared session is fun with 2+ players. Single-player experiences should set `multiplayer` to `null`.");
  lines.push("6. **Store copy:** write a punchy title (≤ 80 chars), a one-line tagline (≤ 140 chars), a 2–4 paragraph description, 3–5 lowercase genres, and a short player brief.");
  lines.push("");
  lines.push("## Recipe JSON schema");
  lines.push("```json");
  lines.push(schemaExample);
  lines.push("```");
  lines.push("");
  lines.push("Field notes:");
  lines.push("- `steps`: shown to the player during install. Each step needs `id`, `label`, `detail`, and `durationMs` (≥ 100).");
  lines.push("- `files`: every staged file relative to the mashup folder, with `path` and `sizeBytes`.");
  lines.push("- `sizeBytes`: total download size of the mashup package.");
  lines.push("- `needs`: games that must be installed before the recipe can apply (`{ \"slug\", \"version\" }`; `version` may be `null`).");
  lines.push("- `firstLaunch`: optional launch hint or command, or `null`.");
  lines.push("- `mode`: `\"mod\"` or `\"mash\"`.");
  lines.push("");
  lines.push("## Test locally before publishing");
  lines.push("Do **not** publish untested work. Before publishing you must:");
  lines.push("1. Install the recipe through the local MashForge backend: `POST /api/library/<slug>/install` and wait for the `install:done` WebSocket event (or poll `GET /api/library` until `status` is `installed`).");
  lines.push("2. Confirm the staging folder contains `recipe.json`, `manifest.json`, `README.txt`, and every file listed in the manifest.");
  lines.push("3. Launch it with `POST /api/library/<slug>/launch`, play a full round in MashForge Arena (countdown → play → results), and verify movement, dash, orb pickups, and scoring feel right.");
  lines.push("4. Uninstall with `POST /api/library/<slug>/uninstall` and confirm the staging folder is removed cleanly.");
  lines.push("5. Fix anything that feels off, then re-install and re-test before you publish.");
  lines.push("");
  lines.push("## Publishing instructions");
  const draftBody = JSON.stringify({
    title: suggestedTitle,
    tagline: "One-line hook for your mashup",
    brief: "What the mashup does and why it is fun",
    gameSlugs: games.map((game) => game.slug),
    remixOf: sourceMashup ? sourceMashup.slug : null,
    cover: null,
  });
  lines.push(`1. Create the draft: \`POST /api/create/drafts\` with JSON body \`${draftBody}\`.`);
  lines.push("2. Check the draft in `GET /api/my-mashups` — it stays private (`status: \"draft\"`) and is hidden from Discover until published.");
  lines.push("3. Publish it: `POST /api/my-mashups/<slug>/publish`. It immediately appears in Discover, search, and the public catalog (`status: \"live\"`).");
  lines.push("4. If you need to take it down, call `DELETE /api/my-mashups/<slug>`.");
  lines.push("");
  lines.push("## Checklist before publishing");
  lines.push("- [ ] Recipe installs cleanly from a fresh state and creates `recipe.json`, `manifest.json`, and `README.txt`");
  lines.push("- [ ] Every file in `recipe.files` is staged and listed in `manifest.json`");
  lines.push("- [ ] Uninstall removes the staging folder and restores the original state");
  lines.push("- [ ] Tested locally end-to-end: install → launch → play a full arena round → leave");
  lines.push("- [ ] Title, tagline, description, and genres are accurate and spoiler-free");
  lines.push("- [ ] Multiplayer limits are realistic (2–16 players) and match the design");
  lines.push("- [ ] Remix sources are credited");
  lines.push("");

  return {
    text: lines.join("\n"),
    games,
    mode,
    sourceMashup: sourceMashup ?? null,
  };
}

function draftRecipe(games: Game[], title: string, brief: string): Recipe {
  const names = games.map((game) => game.shortName || game.name).join(" + ");
  const shortBrief = brief.replace(/\s+/g, " ").trim().slice(0, 140);
  const steps: RecipeStep[] = [
    {
      id: "check",
      label: "Checking game files",
      detail: `Verifying ${names} are installed`,
      durationMs: 4000,
    },
    {
      id: "download",
      label: "Grabbing files",
      detail: `Fetching the ${title} mashup package`,
      durationMs: 12000,
    },
    {
      id: "apply",
      label: "Applying recipe",
      detail: shortBrief || "Applying reversible overrides to your games",
      durationMs: 18000,
    },
    {
      id: "verify",
      label: "Setting things up",
      detail: "Wiring controls, audio, and MashForge Net session",
      durationMs: 8000,
    },
    {
      id: "launch",
      label: "Ready to play",
      detail: "Mashup installed — launch from your Library",
      durationMs: 3000,
    },
  ];
  const files = [
    { path: "mashup/recipe.json", sizeBytes: 4096 },
    { path: "mashup/overrides.json", sizeBytes: 16384 },
    { path: "mashup/README.txt", sizeBytes: 2048 },
  ];
  return {
    steps,
    files,
    sizeBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
    firstLaunch: null,
    needs: games.map((game) => ({ slug: game.slug, version: null })),
    mode: games.length > 1 ? "mash" : "mod",
  };
}

export function buildDraftMashup(input: DraftInput): Mashup {
  const { profile, games, title, tagline, brief, remixOf, cover, sourceMashup } = input;
  const now = nowIso();
  const firstGameSlug = games[0]?.slug ?? "mashup";
  const coverPath = cover || `/media/covers/${remixOf || firstGameSlug}.jpg`;
  const genres = sourceMashup && sourceMashup.genres.length > 0
    ? [...sourceMashup.genres]
    : games.length > 1
      ? ["community", "multiplayer", "co-op"]
      : ["community", "mod"];
  return {
    id: crypto.randomUUID(),
    slug: input.slug,
    title,
    tagline,
    description: brief,
    creator: {
      id: profile.id,
      name: profile.name,
      handle: profile.handle,
      avatarColor: profile.avatarColor,
      avatarEmoji: profile.avatarEmoji,
    },
    games: games.map((game) => ({ ...game })),
    cover: coverPath,
    previewVideo: null,
    gallery: [],
    version: "0.1.0",
    stars: 0,
    installs: 0,
    publishedAt: now,
    updatedAt: now,
    multiplayer: { maxPlayers: 8, connects: true, publicRooms: true },
    genres,
    featured: false,
    launchPick: false,
    recipe: draftRecipe(games, title, brief),
    source: "local",
    status: "draft",
    remixOf: remixOf ?? null,
    userCreated: true,
  };
}
