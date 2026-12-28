# MashForge Arena — canvas client (`src/game/`)

A self-contained React + Canvas client for MashForge's built-in **MashForge Arena** preview session. It renders the
server-authoritative 1600×900 arena on a full-viewport canvas, overlays a glass HUD, handles keyboard input, and
shows countdown and results screens. It has no dependencies beyond `react`, `lucide-react`, and `shared/types.ts`.

## Files

| File | Purpose |
| --- | --- |
| `index.ts` | Public entry: exports `ArenaView`, its prop/chat types, shared arena types, and the pure math helpers. |
| `ArenaView.tsx` | React component: canvas host, HUD, countdown banner, waiting state, results overlay, keyboard handling. |
| `arenaRenderer.ts` | Internal canvas engine (`ArenaRenderer`): background, arena floor, orbs, players, interpolation, particles, confetti. |
| `arenaMath.ts` | Pure helpers: `clamp`, `lerp`, `worldToScreen`, `orbColor`, `formatTime`, `rankPlayers`, and friends. |
| `arena.css` | All styling, scoped under `.arena-stage`. Imported by `ArenaView.tsx`. |
| `arena-env.d.ts` | `declare module "*.css"` so the folder typechecks standalone without `vite/client`. |
| `__tests__/arenaMath.test.ts` | Node test runner unit tests for `arenaMath.ts`. |

## Props

```ts
import { ArenaView } from "../game";
import type { ArenaChatMessage, ArenaViewProps } from "../game";
```

| Prop | Type | Required | Notes |
| --- | --- | --- | --- |
| `state` | `ArenaState \| null` | yes | Latest `arena:state` / `arena:ended` payload. `null` shows the "Joining the arena…" waiting overlay. |
| `profileId` | `string` | yes | Local profile id. Used to highlight the local player (ring, "You" chips, leaderboard row) and for local input lead. |
| `mashup` | `Mashup` | yes | Supplies `title`, `cover` (blurred backdrop + HUD thumb) and `creator.avatarColor` (accent glow). |
| `connected` | `boolean` | yes | WS connection state. `false` switches the top-right pill to a red "Reconnecting" state. |
| `onInput` | `(input: ArenaInput) => void` | yes | Called on every input change, every 100 ms while a key is held, on release, and on window blur. Forward to WS `arena:input`. |
| `onLeave` | `() => void` | yes | "Leave" button (top-right) and "Leave" / "Back to lobby" button in the results overlay. |
| `onRestart` | `() => void` | no | When provided, the results overlay shows a primary "Play again" button. Omit to hide it. |
| `chat` | `ArenaChatMessage[]` | no | Lobby chat messages. The last 3 recent messages render bottom-left; they fade after ~9.5 s and disappear after 14 s. |

```ts
export interface ArenaChatMessage {
  id: string;
  name: string;
  text: string;
  avatarColor: string;
  avatarEmoji: string;
  createdAt: string; // ISO timestamp
}
```

## Integration example

```tsx
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArenaView } from "../game";
import type { ArenaInput, ArenaState } from "../game";
import { socket } from "../lib/ws";

export function PlayPage() {
  const { slug } = useParams();
  const [params] = useSearchParams();
  const arenaId = params.get("arena") ?? "";
  const navigate = useNavigate();
  const [state, setState] = useState<ArenaState | null>(null);
  const [connected, setConnected] = useState(socket.status === "open");
  // ...load `mashup` by slug, collect lobby chat messages into `chat`...

  useEffect(() => {
    const offState = socket.on<{ state: ArenaState }>("arena:state", (msg) => setState(msg.state));
    const offEnded = socket.on<{ state: ArenaState }>("arena:ended", (msg) => setState(msg.state));
    const offStatus = socket.onStatus((status) => setConnected(status === "open"));
    return () => {
      offState();
      offEnded();
      offStatus();
    };
  }, []);

  const onInput = useCallback(
    (input: ArenaInput) => socket.send({ type: "arena:input", arenaId, input }),
    [arenaId],
  );

  const onLeave = useCallback(() => {
    socket.send({ type: "arena:leave", arenaId });
    navigate(-1);
  }, [arenaId, navigate]);

  const onRestart = useCallback(() => {
    void fetch(`/api/arena/${arenaId}/restart`, {
      method: "POST",
      headers: { Authorization: `Bearer ${localStorage.getItem("mashforge.sessionToken") ?? ""}` },
    });
  }, [arenaId]);

  return (
    <ArenaView
      state={state}
      profileId={localStorage.getItem("mashforge.profileId") ?? ""}
      mashup={mashup}
      connected={connected}
      onInput={onInput}
      onLeave={onLeave}
      onRestart={onRestart}
      chat={chat}
    />
  );
}
```

## Behaviour and integration notes

### Layout and stacking

- `.arena-stage` is `position: absolute; inset: 0; z-index: 150` with `overflow: hidden` and `isolation: isolate`.
  Render it as a direct child of a positioned full-viewport container (the app root, or `.app-body` if the arena
  should sit below the titlebar). It intentionally stacks above the titlebar (`z-index: 80`) and sidebar (`40`) and
  below modals (`200`) and toasts (`300`).
- The canvas fills the stage. The 1600×900 world is letterboxed with `scale = min(w / 1600, h / 900)` and centered;
  the blurred mashup cover, grid, glow, vignette, and bottom timer bar fill the whole viewport.
- HUD elements are fixed-size overlays anchored to the four corners and top/bottom center, so the layout holds at
  1280×720, 1440×900, and 1920×1080. A few compact tweaks apply below 1400 px wide and 780 px tall.

### Fonts and styling

- `arena.css` uses `var(--font-display)` / `var(--font-body)` from `src/styles/tokens.css` with Nunito / Inter
  fallbacks. Make sure the app entry imports `@fontsource-variable/nunito` and `@fontsource-variable/inter` (the
  rest of the app already relies on those tokens).
- All classes are prefixed `arena-` and scoped under `.arena-stage`; nothing leaks into the app shell.
- `prefers-reduced-motion` disables CSS animations and canvas confetti/dash particles.

### Input contract

- Keys: `W A S D` and arrow keys move; `Space` dashes. `event.code` is used so the layout is physical-key based.
- Events are ignored when the event target (or `document.activeElement`) is an `input`, `textarea`, `select`,
  `contenteditable`, or `role="textbox"`. Events with `Ctrl` / `Meta` / `Alt` are ignored. `Space` on a focused
  button or link is left alone so buttons stay keyboard-activatable.
- `onInput` fires:
  - immediately when the direction state changes (press or release),
  - immediately on a fresh `Space` press with `dash: true` (edge-triggered; the following sends carry `dash: false`),
  - every 100 ms while any direction key is held,
  - once with all-false when the window loses focus or the tab is hidden, and on unmount if input was active.
- Inputs are not sent while `state` is `null` or `state.status === "ended"`. Held keys are cleared when the match
  ends, so the player re-presses after a restart.
- The local blob gets a small visual lead (up to ~14 px, ~31 px while dashing) in the pressed direction so movement
  feels immediate despite the 20 Hz server tick; it is clamped to the arena and decays when keys are released.

### Server data assumptions

- `startsAt`, `endsAt`, and `dashUntil` are epoch milliseconds (`Date.now()`).
- `facing` is radians (`Math.atan2`). Values outside the radian range are treated as degrees as a fallback.
- `dashUntil` is the end of the 180 ms dash burst; the 1.6 s cooldown is measured from the dash start, so the local
  player's ring refills over `1600 - 180 = 1420 ms` after `dashUntil`.
- `leaderboard` is preferred for ranking; if it is empty (e.g., during countdown) the component falls back to
  `players`. Ties sort by name, then id.
- `winnerId` selects the results headline; if missing, the top-ranked leaderboard entry is used.
- The results overlay labels its secondary action "Back to lobby" when `state.lobbyId` is non-null, otherwise
  "Leave". Both call `onLeave`.
- `onRestart`: after clicking "Play again" the button shows a spinner and "Restarting…" until `state.status` leaves
  `"ended"` (or a 4 s safety timeout). The parent only needs to trigger the restart request; the next
  `arena:state` (`status: "countdown"`) closes the overlay.
- `ping` in the top-right pill comes from the local player's `ArenaPlayer.ping`; when the local player is not in
  `state.players` it shows "Online" (or "Reconnecting" when `connected` is false).

### Canvas rendering

- Background: the mashup cover is loaded with `new Image()`, cover-fit, blurred/dimmed, and cached to an offscreen
  half-resolution layer on load/resize. On top: dark gradient, pulsing brand + mashup-accent glows, animated grid
  and sweep inside the arena, vignette, and a bottom-edge time bar.
- Orbs: 14 orbs (blue radius 15, gold radius 19) with pulsing halo, expanding ring, specular highlight, and a
  rotating sparkle/diamond frame for gold.
- Players: colored blob with radial gradient, glow, emoji or initials, facing pointer, name pill, score badge,
  dash ring + afterimage trail, and a local-player ring that doubles as the dash cooldown indicator.
- Interpolation: each snapshot becomes a target; positions and facing are linearly interpolated from the currently
  rendered position over `INTERP_MS = 80 ms`, so 20 Hz updates look smooth. Teleports (> 340 px) snap.
- Feedback: orb disappearance (or an orb id moving) spawns a collection burst + ring; score increases spawn a
  floating `+N` and ring; dash start spawns a burst and trail; `ended` spawns confetti.
- Overlays drawn on canvas: countdown number with depleting ring, "GO!" flash at match start, final-10-seconds
  countdown, ended dim, bottom timer bar, waiting pulse rings.
- Sizing: `ResizeObserver` on the canvas plus a `window.resize` fallback; backing store is `cssSize × dpr` with DPR
  capped at 2. Rendering runs in a single `requestAnimationFrame` loop that is cancelled on unmount.

### HUD summary

- Top-left: cover thumb, mashup title, "MashForge Arena" badge, live player count.
- Top-center: timer pill (time, status label, progress bar; gold ≤ 30 s, red pulsing ≤ 10 s) and a "Get ready"
  banner during countdown.
- Top-right: ping / connection pill and Leave button.
- Left: leaderboard (top 8, rank, avatar, name, score, local row highlighted, "+N more players" footer).
- Bottom-center: keycap controls hint (`WASD / arrows move · Space dash`); the Space keycap lights up while dashing.
- Bottom-left: last 3 chat bubbles with auto-fade.
- Bottom-right: subtle "Built-in preview session" label.
- Results overlay: winner headline, local placement pill, top-3 podium (2nd · 1st · 3rd), full scrollable
  leaderboard with relative score bars, "Play again" (when `onRestart` is provided) and "Back to lobby" / "Leave".

## Verification

```bash
# Unit tests (18 tests)
npx tsx --test src/game/__tests__/arenaMath.test.ts

# Standalone typecheck of the arena client
npx tsc --ignoreConfig --noEmit --jsx react-jsx --moduleResolution bundler --module esnext \
  --target es2022 --lib dom,es2022 --types react,react-dom --strict --skipLibCheck \
  --esModuleInterop --allowSyntheticDefaultImports --isolatedModules \
  --forceConsistentCasingInFileNames \
  src/game/arena-env.d.ts src/game/index.ts src/game/ArenaView.tsx src/game/arenaRenderer.ts src/game/arenaMath.ts
```

`npm run typecheck` (repo tsconfig, `types: ["node", "vite/client"]`) also covers `src/game`; `arena-env.d.ts` is
compatible with `vite/client`'s `*.css` declaration.
