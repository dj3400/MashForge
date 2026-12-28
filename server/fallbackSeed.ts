import type { Game, Mashup, Profile, Recipe, RecipeStep, Settings } from "../shared/types";

export const SERVER_VERSION = "1.4.3";

export const REGION_IDS = [
  "auto",
  "us-west",
  "us-east",
  "eu-west",
  "eu-central",
  "asia-east",
  "south-america",
  "oceania",
] as const;

export const LOBBY_REGIONS = [
  "us-west",
  "us-east",
  "eu-west",
  "eu-central",
  "asia-east",
  "south-america",
  "oceania",
] as const;

export const AVATAR_COLORS = [
  "#008cfd",
  "#7c5cff",
  "#e5484d",
  "#f59e0b",
  "#10b981",
  "#ec4899",
  "#06b6d4",
  "#f97316",
  "#8b5cf6",
  "#84cc16",
];

export const AVATAR_EMOJIS = [
  "🦊",
  "🐸",
  "🐙",
  "🦄",
  "🐼",
  "🦁",
  "🐯",
  "🐨",
  "🐺",
  "🦉",
  "🐳",
  "🦖",
  "👾",
  "🤖",
  "🎮",
  "⚡",
];

export const DEFAULT_SETTINGS: Settings = {
  overlay: true,
  reduceMotion: false,
  sidebarCollapsed: false,
  region: "auto",
  defaultMaxPlayers: 16,
  demoLibrary: true,
  autoScan: true,
  sounds: true,
};

const BOT_CREATED_AT = "2026-11-01T18:00:00.000Z";

export const BOT_PROFILES: Profile[] = [
  {
    id: "bot-maya",
    name: "Maya",
    handle: "maya",
    avatarColor: "#008cfd",
    avatarEmoji: "🦊",
    bio: "Cozy chaos engineer. Always down for a lobby.",
    createdAt: BOT_CREATED_AT,
    status: "online",
    currentLobbyId: null,
    isBot: true,
    friendCode: "MASHFORGE-MAYA",
  },
  {
    id: "bot-ives",
    name: "Ives",
    handle: "ives",
    avatarColor: "#7c5cff",
    avatarEmoji: "🐙",
    bio: "Soulslike speedrunner turned farm-sim enjoyer.",
    createdAt: BOT_CREATED_AT,
    status: "online",
    currentLobbyId: null,
    isBot: true,
    friendCode: "MASHFORGE-IVES",
  },
  {
    id: "bot-tomas",
    name: "Tomas",
    handle: "tomas",
    avatarColor: "#10b981",
    avatarEmoji: "🐸",
    bio: "Builds bases, breaks physics.",
    createdAt: BOT_CREATED_AT,
    status: "online",
    currentLobbyId: null,
    isBot: true,
    friendCode: "MASHFORGE-TOMA",
  },
  {
    id: "bot-kital",
    name: "Kital",
    handle: "kital",
    avatarColor: "#f59e0b",
    avatarEmoji: "🦁",
    bio: "Competitive MashForge Arena main.",
    createdAt: BOT_CREATED_AT,
    status: "online",
    currentLobbyId: null,
    isBot: true,
    friendCode: "MASHFORGE-KITA",
  },
  {
    id: "bot-juno",
    name: "Juno",
    handle: "juno",
    avatarColor: "#ec4899",
    avatarEmoji: "🦄",
    bio: "Remix artist. Ask me about mashups.",
    createdAt: BOT_CREATED_AT,
    status: "online",
    currentLobbyId: null,
    isBot: true,
    friendCode: "MASHFORGE-JUNO",
  },
  {
    id: "bot-rook",
    name: "Rook",
    handle: "rook",
    avatarColor: "#06b6d4",
    avatarEmoji: "🐺",
    bio: "Night-owl lobby host.",
    createdAt: BOT_CREATED_AT,
    status: "online",
    currentLobbyId: null,
    isBot: true,
    friendCode: "MASHFORGE-ROOK",
  },
];

export const SEED_FRIEND_IDS = ["bot-maya", "bot-ives", "bot-tomas"];
export const SEED_REQUEST_FROM_ID = "bot-juno";

export const DEMO_PICKS = [
  "minecraft",
  "grand-theft-auto-v",
  "gta-v",
  "skyrim",
  "the-elder-scrolls-v-skyrim",
  "elden-ring",
  "cyberpunk-2077",
  "stardew-valley",
  "terraria",
  "portal-2",
  "left-4-dead-2",
  "the-witcher-3-wild-hunt",
  "baldurs-gate-3",
  "garrys-mod",
  "rocket-league",
  "among-us",
  "fortnite",
  "roblox",
  "valorant",
  "league-of-legends",
  "hollow-knight",
  "helldivers-2",
  "palworld",
  "lethal-company",
  "the-sims-4",
  "rust",
  "ark-survival-evolved",
];

export const LOBBY_ADJECTIVES = [
  "amber",
  "brisk",
  "calm",
  "cosmic",
  "crimson",
  "dapper",
  "eager",
  "electric",
  "fuzzy",
  "gentle",
  "golden",
  "groovy",
  "happy",
  "hazy",
  "jolly",
  "lively",
  "lucky",
  "mellow",
  "mighty",
  "misty",
  "neon",
  "nimble",
  "plucky",
  "quick",
  "quiet",
  "rapid",
  "rowdy",
  "silver",
  "sleepy",
  "snappy",
  "solar",
  "spicy",
  "sunny",
  "swift",
  "tiny",
  "turbo",
  "velvet",
  "vivid",
  "witty",
  "zesty",
];

export const LOBBY_ANIMALS = [
  "badger",
  "bear",
  "beaver",
  "bison",
  "cobra",
  "crane",
  "deer",
  "dingo",
  "dolphin",
  "eagle",
  "falcon",
  "ferret",
  "fox",
  "gecko",
  "gopher",
  "heron",
  "husky",
  "ibex",
  "jaguar",
  "koala",
  "lemur",
  "lion",
  "lynx",
  "marmot",
  "moose",
  "narwhal",
  "otter",
  "owl",
  "panda",
  "panther",
  "puffin",
  "rabbit",
  "raven",
  "seal",
  "shark",
  "sloth",
  "tiger",
  "toucan",
  "walrus",
  "wolf",
];

export const BOT_LOBBY_NAMES = [
  "Late night mashup run",
  "Chill lobby, all welcome",
  "Weekend squad — jump in!",
];

export const BOT_LOBBY_CHAT: string[][] = [
  [
    "anyone up for a few rounds?",
    "this mashup is unreal lol",
    "queue up, we need one more!",
  ],
  [
    "voice is open if you want to hop in",
    "okay who's grabbing the gold orbs this time",
    "gg last match, that dash at the end was clean",
  ],
  [
    "one more round then I'm out",
    "new here? just hit ready when you're set",
    "let's see who takes the arena crown tonight",
  ],
];

export const BOT_LOBBY_REPLIES = [
  "haha nice, let's run it!",
  "gg! ready when you are",
  "welcome! hit ready and we'll start",
  "oh for sure, I'm in",
  "lol that's a classic",
  "one more round? 👀",
  "let's gooo",
];

export const BOT_DM_REPLIES = {
  greeting: [
    "hey! good to hear from you 👋",
    "yo! what's up?",
    "hey hey — ready to play?",
  ],
  play: [
    "I'm down! Make a lobby and send me the code.",
    "let's run it — I'll join your lobby in a sec.",
    "yes! invite me when the lobby is up.",
  ],
  create: [
    "have you tried the new mashups on Discover? some wild combos.",
    "I've been messing with a remix idea too — publish yours and I'll try it.",
    "ooh a new mashup? definitely test it locally before you publish.",
  ],
  thanks: ["gg! 🫡", "anytime!", "haha np, catch you in the arena."],
  default: [
    "nice, tell me more!",
    "haha true. want to queue a lobby later?",
    "I'm around if you want to play a round.",
    "sounds good — ping me when you're on MashForge Net.",
  ],
};

export function pickBotDmReply(text: string): string {
  const lower = text.toLowerCase();
  let bucket: keyof typeof BOT_DM_REPLIES = "default";
  if (/\b(hi|hey|hello|yo|sup|morning|evening)\b/.test(lower)) bucket = "greeting";
  else if (/\b(lobby|play|queue|game|match|arena|round|join|invite)\b/.test(lower)) bucket = "play";
  else if (/\b(mashup|create|mod|remix|publish|draft|recipe|build)\b/.test(lower)) bucket = "create";
  else if (/\b(thanks|thank|thx|gg|nice|cool)\b/.test(lower)) bucket = "thanks";
  const options = BOT_DM_REPLIES[bucket];
  return options[Math.floor(Math.random() * options.length)] ?? options[0];
}

export const FALLBACK_GAMES: Game[] = [
  {
    slug: "minecraft",
    name: "Minecraft",
    shortName: "Minecraft",
    steamAppId: null,
    cover: "/media/games/minecraft.jpg",
    storeUrl: "https://www.minecraft.net/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "skyrim",
    name: "The Elder Scrolls V: Skyrim",
    shortName: "Skyrim",
    steamAppId: "489830",
    cover: "/media/games/skyrim.jpg",
    storeUrl: "https://store.steampowered.com/app/489830/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "elden-ring",
    name: "Elden Ring",
    shortName: "Elden Ring",
    steamAppId: "1245620",
    cover: "/media/games/elden-ring.jpg",
    storeUrl: "https://store.steampowered.com/app/1245620/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "cyberpunk-2077",
    name: "Cyberpunk 2077",
    shortName: "Cyberpunk",
    steamAppId: "1091500",
    cover: "/media/games/cyberpunk-2077.jpg",
    storeUrl: "https://store.steampowered.com/app/1091500/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "stardew-valley",
    name: "Stardew Valley",
    shortName: "Stardew",
    steamAppId: "413150",
    cover: "/media/games/stardew-valley.jpg",
    storeUrl: "https://store.steampowered.com/app/413150/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "portal-2",
    name: "Portal 2",
    shortName: "Portal 2",
    steamAppId: "620",
    cover: "/media/games/portal-2.jpg",
    storeUrl: "https://store.steampowered.com/app/620/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "left-4-dead-2",
    name: "Left 4 Dead 2",
    shortName: "L4D2",
    steamAppId: "550",
    cover: "/media/games/left-4-dead-2.jpg",
    storeUrl: "https://store.steampowered.com/app/550/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "terraria",
    name: "Terraria",
    shortName: "Terraria",
    steamAppId: "105600",
    cover: "/media/games/terraria.jpg",
    storeUrl: "https://store.steampowered.com/app/105600/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "grand-theft-auto-v",
    name: "Grand Theft Auto V",
    shortName: "GTA V",
    steamAppId: "271590",
    cover: "/media/games/grand-theft-auto-v.jpg",
    storeUrl: "https://store.steampowered.com/app/271590/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "the-witcher-3-wild-hunt",
    name: "The Witcher 3: Wild Hunt",
    shortName: "Witcher 3",
    steamAppId: "292030",
    cover: "/media/games/the-witcher-3-wild-hunt.jpg",
    storeUrl: "https://store.steampowered.com/app/292030/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "baldurs-gate-3",
    name: "Baldur's Gate 3",
    shortName: "BG3",
    steamAppId: "1086940",
    cover: "/media/games/baldurs-gate-3.jpg",
    storeUrl: "https://store.steampowered.com/app/1086940/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
  {
    slug: "garrys-mod",
    name: "Garry's Mod",
    shortName: "GMod",
    steamAppId: "4000",
    cover: "/media/games/garrys-mod.jpg",
    storeUrl: "https://store.steampowered.com/app/4000/",
    installed: false,
    installPath: null,
    source: "catalog",
    owned: false,
  },
];

const FALLBACK_CREATOR = {
  id: "creator-mashforge-labs",
  name: "MashForge Labs",
  handle: "meltlabs",
  avatarColor: "#008cfd",
  avatarEmoji: "🎮",
};

function fallbackSteps(prefix: string, gameNames: string): RecipeStep[] {
  return [
    {
      id: "check",
      label: "Checking game files",
      detail: `Verifying ${gameNames} are installed`,
      durationMs: 4000,
    },
    {
      id: "download",
      label: "Grabbing files",
      detail: `Fetching the ${prefix} mashup package`,
      durationMs: 14000,
    },
    {
      id: "apply",
      label: "Applying recipe",
      detail: "Backing up originals and applying reversible overrides",
      durationMs: 20000,
    },
    {
      id: "verify",
      label: "Setting things up",
      detail: "Wiring controls, audio, and MashForge Net session",
      durationMs: 9000,
    },
    {
      id: "launch",
      label: "Ready to play",
      detail: "Mashup installed — launch from your Library",
      durationMs: 3000,
    },
  ];
}

function fallbackRecipe(
  slug: string,
  games: Game[],
  sizeBytes: number,
  files: { path: string; sizeBytes: number }[],
): Recipe {
  const names = games.map((g) => g.shortName || g.name).join(" + ");
  return {
    steps: fallbackSteps(slug, names),
    files,
    sizeBytes,
    firstLaunch: null,
    needs: games.map((g) => ({ slug: g.slug, version: null })),
    mode: "mash",
  };
}

function gameBySlug(slug: string): Game {
  const game = FALLBACK_GAMES.find((g) => g.slug === slug);
  if (!game) throw new Error(`Unknown fallback game: ${slug}`);
  return { ...game };
}

function fallbackMashup(input: {
  slug: string;
  title: string;
  tagline: string;
  description: string;
  gameSlugs: string[];
  genres: string[];
  featured: boolean;
  launchPick: boolean;
  stars: number;
  installs: number;
  version: string;
  publishedAt: string;
  multiplayer: { maxPlayers: number; connects: boolean; publicRooms: boolean } | null;
  sizeBytes: number;
  files: { path: string; sizeBytes: number }[];
}): Mashup {
  const games = input.gameSlugs.map(gameBySlug);
  return {
    id: `mashup-${input.slug}`,
    slug: input.slug,
    title: input.title,
    tagline: input.tagline,
    description: input.description,
    creator: { ...FALLBACK_CREATOR },
    games,
    cover: `/media/covers/${input.slug}.jpg`,
    previewVideo: `/media/previews/${input.slug}.mp4`,
    gallery: [
      `/media/gallery/${input.slug}-1.jpg`,
      `/media/gallery/${input.slug}-2.jpg`,
      `/media/gallery/${input.slug}-3.jpg`,
    ],
    version: input.version,
    stars: input.stars,
    installs: input.installs,
    publishedAt: input.publishedAt,
    updatedAt: input.publishedAt,
    multiplayer: input.multiplayer,
    genres: input.genres,
    featured: input.featured,
    launchPick: input.launchPick,
    recipe: fallbackRecipe(input.slug, games, input.sizeBytes, input.files),
    source: "catalog",
    status: "live",
    remixOf: null,
    userCreated: false,
  };
}

export const FALLBACK_MASHUPS: Mashup[] = [
  fallbackMashup({
    slug: "skyrim-stardew",
    title: "Skyrim: Stardew Harvest",
    tagline: "Hang up your dragonbone sword and inherit a farm at the edge of Whiterun.",
    description:
      "A cozy-soulslike mashup that drops Stardew Valley's farming loop into Skyrim's Whiterun Hold. Plant crops, raise chickens, marry your favorite companion, and defend your harvest from the occasional dragon attack. Includes a shared farm for up to 8 players on MashForge Net.",
    gameSlugs: ["skyrim", "stardew-valley"],
    genres: ["rpg", "sandbox", "multiplayer", "co-op"],
    featured: true,
    launchPick: true,
    stars: 4.8,
    installs: 18420,
    version: "1.4.2",
    publishedAt: "2026-12-18T17:00:00.000Z",
    multiplayer: { maxPlayers: 8, connects: true, publicRooms: true },
    sizeBytes: 1_840_000_000,
    files: [
      { path: "mashup/recipe.json", sizeBytes: 4096 },
      { path: "mashup/overrides/farm-cells.json", sizeBytes: 184320 },
      { path: "mashup/scripts/harvest.pex", sizeBytes: 65536 },
      { path: "mashup/README.txt", sizeBytes: 2048 },
    ],
  }),
  fallbackMashup({
    slug: "portal-left-4-science",
    title: "Portal 2: Left 4 Science",
    tagline: "Four survivors. One portal gun. Zero OSHA compliance.",
    description:
      "Aperture Science has a zombie problem. Team up with three friends, solve co-op test chambers while fighting off the infected, and use portals to redirect hordes into bottomless pits. Built for 8-player MashForge Net lobbies with shared chamber progress.",
    gameSlugs: ["portal-2", "left-4-dead-2"],
    genres: ["shooter", "co-op", "multiplayer", "platformer"],
    featured: true,
    launchPick: true,
    stars: 4.7,
    installs: 15230,
    version: "2.1.0",
    publishedAt: "2026-12-15T15:30:00.000Z",
    multiplayer: { maxPlayers: 8, connects: true, publicRooms: true },
    sizeBytes: 2_420_000_000,
    files: [
      { path: "mashup/recipe.json", sizeBytes: 4096 },
      { path: "mashup/overrides/chambers.json", sizeBytes: 262144 },
      { path: "mashup/scripts/infected-waves.nut", sizeBytes: 98304 },
      { path: "mashup/README.txt", sizeBytes: 2048 },
    ],
  }),
  fallbackMashup({
    slug: "cyberpunk-minecraft",
    title: "Cyberpunk 2077: Blocky Night City",
    tagline: "Night City rebuilt block by block, with netrunner mods and neon shaders.",
    description:
      "Explore a voxel Night City full of neon districts, ripperdoc vendors, and braindance quests. Cyberware upgrades are crafted from scavenged components, and up to 16 players can share a persistent city on MashForge Net.",
    gameSlugs: ["cyberpunk-2077", "minecraft"],
    genres: ["sandbox", "rpg", "multiplayer", "adventure"],
    featured: true,
    launchPick: false,
    stars: 4.6,
    installs: 22110,
    version: "1.2.0",
    publishedAt: "2026-12-12T20:00:00.000Z",
    multiplayer: { maxPlayers: 16, connects: true, publicRooms: true },
    sizeBytes: 3_150_000_000,
    files: [
      { path: "mashup/recipe.json", sizeBytes: 4096 },
      { path: "mashup/overrides/districts.json", sizeBytes: 524288 },
      { path: "mashup/scripts/cyberware.js", sizeBytes: 131072 },
      { path: "mashup/README.txt", sizeBytes: 2048 },
    ],
  }),
  fallbackMashup({
    slug: "elden-ring-terraria",
    title: "Elden Ring: Pixel Ring",
    tagline: "Prepare to die in 2D. Again. And again.",
    description:
      "The Lands Between reimagined as a hand-crafted 2D metroidvania. Dodge-roll through pixel-art bosses, collect runes, and summon up to three co-op partners for the night's boss rush.",
    gameSlugs: ["elden-ring", "terraria"],
    genres: ["soulslike", "action", "multiplayer", "rpg"],
    featured: false,
    launchPick: true,
    stars: 4.5,
    installs: 9870,
    version: "1.0.9",
    publishedAt: "2026-12-09T13:00:00.000Z",
    multiplayer: { maxPlayers: 4, connects: true, publicRooms: true },
    sizeBytes: 1_120_000_000,
    files: [
      { path: "mashup/recipe.json", sizeBytes: 4096 },
      { path: "mashup/overrides/bosses.json", sizeBytes: 196608 },
      { path: "mashup/scripts/runes.lua", sizeBytes: 49152 },
      { path: "mashup/README.txt", sizeBytes: 2048 },
    ],
  }),
  fallbackMashup({
    slug: "witcher-gta",
    title: "The Witcher 3: Los Santos Contract",
    tagline: "Geralt takes a contract in Los Santos. Roach gets a sports car.",
    description:
      "A single-player story mashup that drops Geralt into Los Santos with witcher senses, a silver sword, and a very confused taxi driver. Follow a five-hour contract across the city, hunting monsters hiding in plain sight.",
    gameSlugs: ["the-witcher-3-wild-hunt", "grand-theft-auto-v"],
    genres: ["rpg", "action", "adventure"],
    featured: false,
    launchPick: false,
    stars: 4.4,
    installs: 7640,
    version: "1.1.3",
    publishedAt: "2026-12-05T18:45:00.000Z",
    multiplayer: null,
    sizeBytes: 2_760_000_000,
    files: [
      { path: "mashup/recipe.json", sizeBytes: 4096 },
      { path: "mashup/overrides/contracts.json", sizeBytes: 327680 },
      { path: "mashup/scripts/witcher-senses.js", sizeBytes: 81920 },
      { path: "mashup/README.txt", sizeBytes: 2048 },
    ],
  }),
  fallbackMashup({
    slug: "baldurs-gate-garrys-mod",
    title: "Baldur's Gate 3: Physics Gate",
    tagline: "Roll for initiative, then launch a goblin with a physics gun.",
    description:
      "Faerûn's rules meet Garry's Mod chaos. Every spell slot can be spent on physics contraptions, and the tabletop campaign continues across 8-player MashForge Net sessions with a shared DM screen.",
    gameSlugs: ["baldurs-gate-3", "garrys-mod"],
    genres: ["rpg", "sandbox", "multiplayer", "co-op"],
    featured: false,
    launchPick: true,
    stars: 4.3,
    installs: 6120,
    version: "0.9.8",
    publishedAt: "2026-12-01T16:20:00.000Z",
    multiplayer: { maxPlayers: 8, connects: true, publicRooms: true },
    sizeBytes: 2_980_000_000,
    files: [
      { path: "mashup/recipe.json", sizeBytes: 4096 },
      { path: "mashup/overrides/spells.json", sizeBytes: 294912 },
      { path: "mashup/scripts/physics-gun.lua", sizeBytes: 73728 },
      { path: "mashup/README.txt", sizeBytes: 2048 },
    ],
  }),
];
