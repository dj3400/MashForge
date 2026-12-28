import { test } from "node:test";
import assert from "node:assert/strict";
import type { ArenaLeaderboardEntry } from "../../../shared/types";
import {
  BRAND_COLOR,
  DASH_COOLDOWN_MS,
  DASH_DURATION_MS,
  GOLD_ORB_RADIUS,
  ORB_RADIUS,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  avatarGradient,
  clamp,
  clamp01,
  coverRect,
  dashReadyProgress,
  easeOutCubic,
  easeOutQuad,
  formatTime,
  hashString,
  hexToRgb,
  initials,
  inputVector,
  isDashing,
  lerp,
  lerpAngle,
  normalizeHex,
  orbColor,
  orbPalette,
  orbRadius,
  rankPlayers,
  screenToWorld,
  shade,
  shortestAngleDelta,
  toRadians,
  withAlpha,
  worldToScreen,
  worldTransform,
} from "../arenaMath";

function entry(id: string, name: string, score: number): ArenaLeaderboardEntry {
  return { id, name, score, avatarColor: "#008cfd", avatarEmoji: "🎮" };
}

test("world constants match the server contract", () => {
  assert.equal(WORLD_WIDTH, 1600);
  assert.equal(WORLD_HEIGHT, 900);
  assert.equal(ORB_RADIUS, 15);
  assert.equal(GOLD_ORB_RADIUS, 19);
  assert.equal(DASH_DURATION_MS, 180);
  assert.equal(DASH_COOLDOWN_MS, 1600);
});

test("clamp keeps values inside bounds and handles NaN", () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-3, 0, 10), 0);
  assert.equal(clamp(42, 0, 10), 10);
  assert.equal(clamp(0, 0, 0), 0);
  assert.equal(clamp(Number.NaN, 4, 9), 4);
  assert.equal(clamp01(1.7), 1);
  assert.equal(clamp01(-0.2), 0);
  assert.equal(clamp01(0.35), 0.35);
});

test("lerp interpolates and extrapolates linearly", () => {
  assert.equal(lerp(0, 10, 0), 0);
  assert.equal(lerp(0, 10, 1), 10);
  assert.equal(lerp(0, 10, 0.5), 5);
  assert.equal(lerp(10, 20, 2), 30);
  assert.equal(lerp(-4, 4, 0.25), -2);
});

test("easing helpers are clamped and hit their endpoints", () => {
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.equal(easeOutCubic(-1), 0);
  assert.equal(easeOutCubic(4), 1);
  assert.ok(easeOutCubic(0.5) > 0.5);
  assert.equal(easeOutQuad(0), 0);
  assert.equal(easeOutQuad(1), 1);
  assert.ok(easeOutQuad(0.5) > 0.5);
  assert.ok(easeOutCubic(0.5) > easeOutQuad(0.5));
});

test("worldTransform letterboxes 16:9 into common viewports", () => {
  assert.deepEqual(worldTransform({ width: 1280, height: 720 }), { scale: 0.8, offsetX: 0, offsetY: 0 });
  assert.deepEqual(worldTransform({ width: 1920, height: 1080 }), { scale: 1.2, offsetX: 0, offsetY: 0 });

  const tall = worldTransform({ width: 1440, height: 900 });
  assert.equal(tall.scale, 0.9);
  assert.equal(tall.offsetX, 0);
  assert.equal(tall.offsetY, 45);

  const ultrawide = worldTransform({ width: 2560, height: 1080 });
  assert.equal(ultrawide.scale, 1.2);
  assert.equal(ultrawide.offsetX, 320);
  assert.equal(ultrawide.offsetY, 0);

  assert.deepEqual(worldTransform({ width: 0, height: 0 }), { scale: 0, offsetX: 0, offsetY: 0 });
});

test("worldToScreen maps world corners and center through the letterbox", () => {
  const viewport = { width: 1440, height: 900 };
  assert.deepEqual(worldToScreen(0, 0, viewport), { x: 0, y: 45, scale: 0.9 });
  assert.deepEqual(worldToScreen(1600, 900, viewport), { x: 1440, y: 855, scale: 0.9 });
  assert.deepEqual(worldToScreen(800, 450, viewport), { x: 720, y: 450, scale: 0.9 });

  const hd = worldToScreen(800, 450, { width: 1280, height: 720 });
  assert.equal(hd.x, 640);
  assert.equal(hd.y, 360);
  assert.equal(hd.scale, 0.8);
});

test("screenToWorld is the inverse of worldToScreen", () => {
  const viewports = [
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
    { width: 2560, height: 1080 },
  ];
  const points = [
    [0, 0],
    [800, 450],
    [1600, 900],
    [123, 456],
  ];
  for (const viewport of viewports) {
    for (const [wx, wy] of points) {
      const screen = worldToScreen(wx, wy, viewport);
      const back = screenToWorld(screen.x, screen.y, viewport);
      assert.ok(Math.abs(back.x - wx) < 1e-9, `x round-trip for ${wx},${wy}`);
      assert.ok(Math.abs(back.y - wy) < 1e-9, `y round-trip for ${wx},${wy}`);
    }
  }
  assert.deepEqual(screenToWorld(10, 10, { width: 0, height: 0 }), { x: 0, y: 0 });
});

test("coverRect fills the destination and centers overflow", () => {
  assert.deepEqual(coverRect(1280, 720, 1280, 720), { x: 0, y: 0, width: 1280, height: 720 });

  const square = coverRect(1280, 720, 1000, 1000);
  assert.ok(Math.abs(square.width - 1777.7777777777778) < 1e-9);
  assert.equal(square.height, 1000);
  assert.ok(Math.abs(square.x - -388.8888888888889) < 1e-9);
  assert.equal(square.y, 0);

  const wide = coverRect(500, 500, 1000, 500);
  assert.deepEqual(wide, { x: 0, y: -250, width: 1000, height: 1000 });

  const tall = coverRect(720, 1280, 1000, 500);
  assert.equal(tall.width, 1000);
  assert.ok(Math.abs(tall.height - 1777.7777777777778) < 1e-9);
  assert.equal(tall.x, 0);
  assert.ok(Math.abs(tall.y - -638.8888888888889) < 1e-9);

  assert.deepEqual(coverRect(0, 720, 1000, 500), { x: 0, y: 0, width: 1000, height: 500 });
});

test("orbColor and orbPalette expose the blue and gold identities", () => {
  assert.equal(orbColor("blue"), "#38bdf8");
  assert.equal(orbColor("gold"), "#ffc53d");
  assert.equal(orbPalette("blue").core, "#38bdf8");
  assert.equal(orbPalette("gold").core, "#ffc53d");
  assert.notEqual(orbPalette("blue").bright, orbPalette("gold").bright);
  assert.equal(orbRadius("blue"), ORB_RADIUS);
  assert.equal(orbRadius("gold"), GOLD_ORB_RADIUS);
  assert.equal(orbColor("mystery" as "blue"), orbColor("blue"));
});

test("formatTime renders m:ss and rounds up partial seconds", () => {
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(-500), "0:00");
  assert.equal(formatTime(1), "0:01");
  assert.equal(formatTime(999), "0:01");
  assert.equal(formatTime(1000), "0:01");
  assert.equal(formatTime(1001), "0:02");
  assert.equal(formatTime(59000), "0:59");
  assert.equal(formatTime(60000), "1:00");
  assert.equal(formatTime(61000), "1:01");
  assert.equal(formatTime(179001), "3:00");
  assert.equal(formatTime(180000), "3:00");
  assert.equal(formatTime(3599999), "60:00");
  assert.equal(formatTime(Number.NaN), "0:00");
  assert.equal(formatTime(Number.POSITIVE_INFINITY), "0:00");
});

test("rankPlayers sorts by score, then name, then id without mutating input", () => {
  const players = [entry("c", "Maya", 4), entry("a", "Ives", 9), entry("b", "Juno", 4), entry("d", "Tomas", 1)];
  const ranked = rankPlayers(players);
  assert.deepEqual(
    ranked.map((p) => p.id),
    ["a", "b", "c", "d"],
  );
  assert.deepEqual(
    players.map((p) => p.id),
    ["c", "a", "b", "d"],
  );
  assert.notEqual(ranked, players);

  const caseTie = rankPlayers([entry("z", "zoe", 2), entry("y", "Zoe", 2), entry("x", "Amy", 2)]);
  assert.deepEqual(
    caseTie.map((p) => p.name),
    ["Amy", "Zoe", "zoe"],
  );

  const idTie = rankPlayers([entry("b", "Same", 3), entry("a", "Same", 3)]);
  assert.deepEqual(
    idTie.map((p) => p.id),
    ["a", "b"],
  );

  assert.deepEqual(rankPlayers([]), []);
});

test("initials derives compact monograms", () => {
  assert.equal(initials("Maya"), "MA");
  assert.equal(initials("Maya Lin"), "ML");
  assert.equal(initials("  maya   lin  "), "ML");
  assert.equal(initials("a b c"), "AC");
  assert.equal(initials("x"), "X");
  assert.equal(initials(""), "?");
  assert.equal(initials("   "), "?");
});

test("normalizeHex, hexToRgb, withAlpha and shade handle colors safely", () => {
  assert.equal(normalizeHex("#008CFD"), "#008cfd");
  assert.equal(normalizeHex("#ABC"), "#aabbcc");
  assert.equal(normalizeHex("not-a-color"), BRAND_COLOR);
  assert.equal(normalizeHex(null), BRAND_COLOR);
  assert.equal(normalizeHex(undefined, "#ff0000"), "#ff0000");

  assert.deepEqual(hexToRgb("#008cfd"), { r: 0, g: 140, b: 253 });
  assert.deepEqual(hexToRgb("bogus"), { r: 0, g: 140, b: 253 });

  assert.equal(withAlpha("#008cfd", 0.5), "rgba(0, 140, 253, 0.5)");
  assert.equal(withAlpha("#008cfd", 4), "rgba(0, 140, 253, 1)");
  assert.equal(withAlpha("#008cfd", -1), "rgba(0, 140, 253, 0)");

  assert.equal(shade("#008cfd", 0), "rgb(0, 140, 253)");
  assert.equal(shade("#008cfd", 1), "rgb(255, 255, 255)");
  assert.equal(shade("#008cfd", -1), "rgb(0, 0, 0)");
  assert.equal(shade("#808080", 0.5), "rgb(192, 192, 192)");

  const gradient = avatarGradient("#008cfd");
  assert.ok(gradient.startsWith("linear-gradient(145deg, #008cfd, rgb("));
});

test("toRadians accepts radians and falls back to degrees for out-of-range values", () => {
  assert.equal(toRadians(Math.PI / 2), Math.PI / 2);
  assert.equal(toRadians(-Math.PI), -Math.PI);
  assert.ok(Math.abs(toRadians(180) - Math.PI) < 1e-12);
  assert.ok(Math.abs(toRadians(-90) - -Math.PI / 2) < 1e-12);
  assert.equal(toRadians(Number.NaN), 0);
});

test("shortestAngleDelta and lerpAngle take the short way around", () => {
  assert.ok(Math.abs(shortestAngleDelta(0, Math.PI / 2) - Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(shortestAngleDelta(0, (3 * Math.PI) / 2) - -Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(shortestAngleDelta(3, -3) - (Math.PI * 2 - 6)) < 1e-12);

  assert.ok(Math.abs(lerpAngle(0, Math.PI / 2, 0.5) - Math.PI / 4) < 1e-12);
  const wrapped = lerpAngle(3, -3, 0.5);
  assert.ok(Math.abs(Math.abs(wrapped) - Math.PI) < 0.01);
});

test("isDashing and dashReadyProgress follow the 180ms / 1.6s dash rules", () => {
  const now = 100000;
  assert.equal(isDashing(now + 100, now), true);
  assert.equal(isDashing(now, now), false);
  assert.equal(isDashing(0, now), false);
  assert.equal(isDashing(Number.NaN, now), false);

  const recovery = DASH_COOLDOWN_MS - DASH_DURATION_MS;
  assert.equal(dashReadyProgress(0, now), 1);
  assert.equal(dashReadyProgress(Number.NaN, now), 1);
  assert.equal(dashReadyProgress(now + 180, now), 0);
  assert.equal(dashReadyProgress(now + 180, now + 180), 0);
  assert.equal(dashReadyProgress(now + 180, now + 180 + recovery / 2), 0.5);
  assert.equal(dashReadyProgress(now + 180, now + 180 + recovery), 1);
  assert.equal(dashReadyProgress(now + 180, now + 180 + recovery + 5000), 1);
});

test("inputVector normalizes directions and ignores opposing keys", () => {
  assert.deepEqual(inputVector({ up: false, down: false, left: false, right: false }), {
    x: 0,
    y: 0,
    active: false,
  });
  assert.deepEqual(inputVector({ up: false, down: false, left: false, right: true }), {
    x: 1,
    y: 0,
    active: true,
  });
  assert.deepEqual(inputVector({ up: true, down: false, left: false, right: false }), {
    x: 0,
    y: -1,
    active: true,
  });
  const diagonal = inputVector({ up: true, down: false, left: false, right: true });
  assert.ok(Math.abs(diagonal.x - Math.SQRT1_2) < 1e-12);
  assert.ok(Math.abs(diagonal.y + Math.SQRT1_2) < 1e-12);
  assert.equal(diagonal.active, true);
  assert.equal(inputVector({ up: true, down: true, left: false, right: false }).active, false);
  assert.equal(inputVector({ up: false, down: false, left: true, right: true }).active, false);
});

test("hashString is deterministic and unsigned", () => {
  assert.equal(hashString("orb-1"), hashString("orb-1"));
  assert.notEqual(hashString("orb-1"), hashString("orb-2"));
  const value = hashString("mashforge-net-arena");
  assert.ok(value >= 0 && value <= 0xffffffff);
  assert.equal(Number.isInteger(value), true);
});
