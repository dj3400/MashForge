#!/usr/bin/env python3
"""Build the MashForge local media library and seed catalog.

Reads the archived launch-era Melty cards (cards.json) and catalog (catalog.json),
selects ~72 mashups, downloads/processes covers, preview clips, gallery stills and
game box art into public/media/, and writes data/seed/{catalog,games,seed-report}.json.

Re-runnable and idempotent: valid existing media files are reused unless --force is passed.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import random
import re
import sys
import threading
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import quote, urljoin

try:
    import requests
except Exception:  # pragma: no cover - requests is expected to be installed
    requests = None

from PIL import Image, ImageDraw, ImageFilter, ImageFont

# --------------------------------------------------------------------------------------
# Paths & constants
# --------------------------------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parent.parent
MEDIA_DIR = REPO_ROOT / "public" / "media"
COVERS_DIR = MEDIA_DIR / "covers"
PREVIEWS_DIR = MEDIA_DIR / "previews"
GALLERY_DIR = MEDIA_DIR / "gallery"
GAMES_DIR = MEDIA_DIR / "games"
SEED_DIR = REPO_ROOT / "data" / "seed"

DEFAULT_WAYBACK_DIR = Path(os.environ.get("MELTY_WAYBACK_DIR", "melty-ref/wayback"))
MELTY_BASE = "https://melty.gg"

TARGET_SELECTED = 72
TOP_INSTALLS = 45
TOP_MULTIPLAYER = 30
MIN_SINGLE_GAME_MODS = 10
MAX_PREVIEWS = 16
MAX_PREVIEW_BYTES = 3 * 1024 * 1024
MAX_GALLERY_CARDS = 24
MAX_GALLERY_PER_CARD = 2

COVER_SIZE = (1280, 720)
GAME_COVER_SIZE = (600, 900)
JPEG_QUALITY = 82

REQUIRED_SLUGS = [
    "skycraft", "er-mario", "minecraft-ring", "mario-64-in-minecraft", "starcraft-valley",
    "cs2-skyrim-offensive", "portalpeak-infinite", "tf2craft-2", "reskate", "ultracraft-4",
    "minecraft-x-gta-v-4", "the-binding-of-steve", "subnauticraft-2", "cupcraft",
    "left-4-craft-5", "terracraft-expanded", "neighborcraft-2", "goatcraft-4", "forestcraft-12",
    "mc-x-gta-v-chat-survie-vol", "ultra-r-e-p-o", "cs2-operator", "dash-dimension",
    "baldi-s-basics-in-minecraft", "blendcraft", "minecraft-evil-4", "steve-vs-bloons",
]

FEATURED_SLUGS = [
    "minecraft-ring", "skycraft", "mario-64-in-minecraft", "ultracraft-4", "minecraft-x-gta-v-4",
    "er-mario", "tf2craft-2", "subnauticraft-2", "starcraft-valley", "baldi-s-basics-in-minecraft",
]

LAUNCH_PICK_SLUGS = FEATURED_SLUGS + [
    "portalpeak-infinite", "cs2-skyrim-offensive", "the-binding-of-steve", "cupcraft",
    "terracraft-expanded", "dash-dimension",
]

# Mirrors src/lib/constants.ts so seeded avatars match the frontend palette.
AVATAR_COLORS = [
    "#008cfd", "#7c5cff", "#e5484d", "#f59e0b", "#10b981",
    "#ec4899", "#06b6d4", "#f97316", "#8b5cf6", "#84cc16",
]
AVATAR_EMOJIS = ["🦊", "🐸", "🐙", "🦄", "🐼", "🦁", "🐯", "🐨", "🐺", "🦉", "🐳", "🦖", "👾", "🤖", "🎮", "⚡"]

GENRE_VOCAB = [
    "sandbox", "soulslike", "multiplayer", "action", "co-op", "shooter",
    "survival", "platformer", "racing", "horror", "rpg", "adventure",
]

CATALOG_GENRE_MAP = {
    "shooters": "shooter",
    "horror": "horror",
    "roguelikes": "action",
    "simulation": "sandbox",
    "survival": "survival",
    "rpgs": "rpg",
    "zombies": "horror",
    "sandbox": "sandbox",
    "soulslike": "soulslike",
    "platformers": "platformer",
    "strategy": "action",
    "racing": "racing",
    "puzzle": "adventure",
    "cards": "action",
    "metroidvania": "platformer",
    "towerDefense": "action",
    "vr": "adventure",
}

GENRE_KEYWORDS = [
    ("soulslike", ["soulslike", "souls", "elden ring", "elden", "dark souls", "sekiro", "bloodborne", "lands between", "boss rush"]),
    ("horror", ["horror", "scary", "zombie", "resident evil", "poppy playtime", "backrooms", "baldi", "hello neighbor", "five nights", "fnaf", "granny", "phasmophobia", "lethal company", "mimic", "evil", "nightmare", "haunted"]),
    ("racing", ["racing", "race", "drift", "kart", "skate", "beamng", "forza", "need for speed", "rally", "track", "vehicle", "driving"]),
    ("shooter", ["shooter", "shoot", "gun", "fps", "counter-strike", "cs2", "cs 1.6", "team fortress", "tf2", "left 4 dead", "risk of rain", "ultrakill", "doom", "call of duty", "valorant", "apex", "halo", "battlefield", "sniper", "bullet"]),
    ("platformer", ["platformer", "platform", "mario", "celeste", "hollow knight", "cuphead", "sonic", "geometry dash", "crash bandicoot", "rayman", "metroid", "kirby", "donkey kong"]),
    ("survival", ["survival", "survive", "hardcore", "hunger", "subnautica", "the forest", "terraria", "rust", "dayz", "castaway", "stranded"]),
    ("rpg", ["rpg", "skyrim", "stardew", "deltarune", "undertale", "pokemon", "zelda", "quest", "fantasy", "witcher", "fallout", "cyberpunk", "league of legends", "rift", "dungeon", "magic"]),
    ("sandbox", ["sandbox", "minecraft", "build", "crafting", "block", "creative", "blender", "garry", "gmod"]),
    ("co-op", ["co-op", "coop", "co op", "together", "with friends", "team up", "crew", "duo", "versus"]),
    ("action", ["action", "fight", "battle", "combat", "beat", "hack", "slash", "gta", "grand theft auto", "war", "arena", "brawl", "wrestl", "mayhem", "chaos", "bloons", "tower defense"]),
    ("adventure", ["adventure", "explore", "journey", "portal", "open world", "island", "expedition", "peak"]),
]

PALETTES = [
    ("#0b1d3a", "#008cfd", "#38e1ff"),
    ("#2a0f5c", "#d946ef", "#fde047"),
    ("#052e2b", "#10b981", "#a3e635"),
    ("#431407", "#f97316", "#fef08a"),
    ("#1e1b4b", "#6366f1", "#c4b5fd"),
    ("#4c0519", "#e11d48", "#fda4af"),
    ("#083344", "#06b6d4", "#a5f3fc"),
    ("#312e81", "#8b5cf6", "#f472b6"),
    ("#14532d", "#84cc16", "#fef9c3"),
    ("#3b0764", "#a855f7", "#22d3ee"),
    ("#0c4a6e", "#0ea5e9", "#fbbf24"),
    ("#450a0a", "#ef4444", "#fca5a5"),
]

FONT_BLACK = [
    r"C:\Windows\Fonts\seguibl.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]
FONT_BOLD = [
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]
FONT_SEMI = [
    r"C:\Windows\Fonts\seguisb.ttf",
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]
FONT_REG = [
    r"C:\Windows\Fonts\segoeui.ttf",
    r"C:\Windows\Fonts\arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
]

MEDIA_README = """# MashForge media

Covers, preview clips, gallery stills, and game box art in this folder are sourced from the
public Melty launch-era catalog (melty.gg, archived October 2026 snapshot) for a personal,
non-commercial recreation of the Melty experience. All trademarks, game artwork, and clip
content belong to their respective owners.

- `covers/<slug>.jpg` — 1280x720 mashup covers (downloaded from the launch-era catalog, or
  generated locally with PIL when no cover was archived or the download failed)
- `previews/<slug>.mp4` — short preview clips (3 MB or smaller)
- `gallery/<slug>-N.jpg` — extra 1280x720 screenshots from the launch-era media list
- `games/<slug>.jpg` — 600x900 game box art (Steam CDN, Melty game assets, or generated)

Everything here is rebuilt by `scripts/build-assets.py` from the local wayback archive
(`cards.json` and `catalog.json`); re-run that script to regenerate the media and
`data/seed/{catalog,games,seed-report}.json`.
"""

# --------------------------------------------------------------------------------------
# Small utilities
# --------------------------------------------------------------------------------------


def log(msg: str) -> None:
    print(msg, flush=True)


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, path)


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(tmp, path)


def sha_bytes(*parts: str) -> bytes:
    return hashlib.sha256("|".join(parts).encode("utf-8")).digest()


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii")
    text = text.lower()
    text = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    text = re.sub(r"-{2,}", "-", text)
    return text or "creator"


def clean_creator_name(name: str) -> str:
    name = " ".join((name or "").split()).strip()
    if not name:
        return "MashForge Creator"
    m = re.match(r"^(.*?)\s*\(([^)]*)\)\s*$", name)
    if m and m.group(1).strip().lower() == m.group(2).strip().lower():
        name = m.group(1).strip()
    return name


def clean_tagline(text: str) -> str:
    t = " ".join((text or "").split()).strip()
    t = re.sub(r"\s+(READ ABOUT|READ MORE|LEARN MORE|WATCH NOW|WATCH)\s*$", "", t, flags=re.I).strip()
    return t


def ensure_sentence(text: str) -> str:
    text = " ".join((text or "").split()).strip()
    if not text:
        return ""
    if text[-1] not in ".!?":
        text += "."
    return text


def human_size(n: int) -> str:
    if n >= 1024 ** 3:
        return f"{n / 1024 ** 3:.2f} GB"
    if n >= 1024 ** 2:
        return f"{n / 1024 ** 2:.1f} MB"
    if n >= 1024:
        return f"{n / 1024:.0f} KB"
    return f"{n} B"


def melty_url(path: str) -> str:
    if not path:
        return ""
    if path.startswith("http://") or path.startswith("https://"):
        return path
    return urljoin(MELTY_BASE + "/", path.lstrip("/"))


def base_media_url(url: str) -> str:
    u = (url or "").split("?")[0].rstrip("/")
    if u.endswith("/poster"):
        u = u[: -len("/poster")]
    return u


# --------------------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------------------

_thread_local = threading.local()


def _session():
    if requests is None:
        return None
    s = getattr(_thread_local, "session", None)
    if s is None:
        s = requests.Session()
        s.headers.update({"User-Agent": "MashForge-AssetBuilder/1.0 (personal recreation)"})
        _thread_local.session = s
    return s


def http_get(url: str, timeout=(10, 30), max_bytes: int | None = None, retries: int = 1) -> dict:
    """GET a URL with redirects, one retry, and an optional byte cap.

    Returns {ok, data, content_type, final_url, error, too_large}.
    """
    last_err = "request failed"
    sess = _session()
    if sess is None:
        return {"ok": False, "error": "requests library unavailable"}
    for attempt in range(retries + 1):
        try:
            with sess.get(url, timeout=timeout, stream=True, allow_redirects=True) as r:
                ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                if r.status_code != 200:
                    last_err = f"HTTP {r.status_code}"
                    if 400 <= r.status_code < 500 and r.status_code != 429:
                        break
                    continue
                clen = r.headers.get("Content-Length")
                if max_bytes is not None and clen and clen.isdigit() and int(clen) > max_bytes:
                    return {
                        "ok": False, "too_large": True, "content_type": ctype, "final_url": r.url,
                        "error": f"too large ({int(clen)} bytes > {max_bytes})",
                    }
                buf = bytearray()
                for chunk in r.iter_content(64 * 1024):
                    if not chunk:
                        continue
                    buf.extend(chunk)
                    if max_bytes is not None and len(buf) > max_bytes:
                        return {
                            "ok": False, "too_large": True, "content_type": ctype, "final_url": r.url,
                            "error": f"too large (> {max_bytes} bytes)",
                        }
                return {"ok": True, "data": bytes(buf), "content_type": ctype, "final_url": r.url}
        except Exception as exc:  # network errors, timeouts, broken streams
            last_err = f"{type(exc).__name__}: {exc}"
            continue
    return {"ok": False, "error": last_err}


# --------------------------------------------------------------------------------------
# Image helpers
# --------------------------------------------------------------------------------------


def try_open_image(data: bytes, min_w: int = 100, min_h: int = 100):
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
        if img.width < min_w or img.height < min_h:
            return None
        return img
    except Exception:
        return None


def crop_resize(img: Image.Image, size: tuple[int, int]) -> Image.Image:
    tw, th = size
    img = img.convert("RGB")
    w, h = img.size
    target_ratio = tw / th
    ratio = w / h
    if abs(ratio - target_ratio) > 1e-3:
        if ratio > target_ratio:
            nw = max(1, int(round(h * target_ratio)))
            x0 = (w - nw) // 2
            img = img.crop((x0, 0, x0 + nw, h))
        else:
            nh = max(1, int(round(w / target_ratio)))
            y0 = (h - nh) // 2
            img = img.crop((0, y0, w, y0 + nh))
    upscaled = w < tw
    img = img.resize((tw, th), Image.Resampling.LANCZOS)
    if upscaled:
        img = img.filter(ImageFilter.UnsharpMask(radius=1.1, percent=55, threshold=2))
    return img


def save_jpeg(img: Image.Image, path: Path, quality: int = JPEG_QUALITY) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    img.convert("RGB").save(tmp, "JPEG", quality=quality, optimize=True, progressive=True)
    os.replace(tmp, path)


def is_valid_jpeg(path: Path, size: tuple[int, int]) -> bool:
    try:
        if not path.exists() or path.stat().st_size < 1500:
            return False
        with Image.open(path) as im:
            im.load()
            return im.format == "JPEG" and im.size == size
    except Exception:
        return False


def is_valid_mp4(path: Path) -> bool:
    try:
        if not path.exists() or path.stat().st_size < 4096:
            return False
        with open(path, "rb") as f:
            head = f.read(64)
        return b"ftyp" in head
    except Exception:
        return False


def looks_like_mp4(data: bytes, ctype: str) -> bool:
    if len(data) < 4096:
        return False
    if b"ftyp" in data[:64]:
        return True
    return ctype.startswith("video/") and len(data) > 10000


# --------------------------------------------------------------------------------------
# Generated art (PIL)
# --------------------------------------------------------------------------------------


def hex_to_rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def lerp_rgb(c1, c2, t: float):
    return tuple(int(round(c1[i] + (c2[i] - c1[i]) * t)) for i in range(3))


def pick_palette(key: str):
    h = sha_bytes("palette", key)
    return PALETTES[h[0] % len(PALETTES)]


def load_font(candidates: list[str], size: int):
    for p in candidates:
        if p and os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                continue
    try:
        return ImageFont.load_default(size=size)
    except Exception:
        return ImageFont.load_default()


def text_width(draw: ImageDraw.ImageDraw, text: str, font) -> float:
    try:
        return draw.textlength(text, font=font)
    except Exception:
        bbox = font.getbbox(text)
        return bbox[2] - bbox[0]


def wrap_text(draw, text: str, font, max_width: float, max_lines: int | None = None) -> list[str]:
    words = text.split()
    lines: list[str] = []
    cur = ""
    for w in words:
        trial = (cur + " " + w).strip()
        if not cur or text_width(draw, trial, font) <= max_width:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    if max_lines and len(lines) > max_lines:
        lines = lines[:max_lines]
        last = lines[-1]
        while last and text_width(draw, last + "…", font) > max_width:
            last = last[:-1].rstrip()
        lines[-1] = last + "…"
    return lines or [""]


def fit_text_block(draw, text: str, font_paths: list[str], max_size: int, min_size: int, max_width: float, max_lines: int):
    size = max_size
    while size >= min_size:
        font = load_font(font_paths, size)
        lines = wrap_text(draw, text, font, max_width)
        if len(lines) <= max_lines and all(text_width(draw, ln, font) <= max_width for ln in lines):
            return lines, font
        size -= 4
    font = load_font(font_paths, min_size)
    return wrap_text(draw, text, font, max_width, max_lines=max_lines), font


def draw_text_shadow(draw, xy, text: str, font, fill, shadow=(0, 0, 0), offset=(0, 4)) -> None:
    x, y = xy
    draw.text((x + offset[0], y + offset[1]), text, font=font, fill=shadow)
    draw.text((x, y), text, font=font, fill=fill)


def draw_pill(img: Image.Image, x: int, y: int, text: str, font, bg, fg, pad_x: int = 18, pad_y: int = 10) -> tuple[int, int]:
    draw = ImageDraw.Draw(img)
    tw = text_width(draw, text, font)
    bbox = font.getbbox(text)
    th = bbox[3] - bbox[1]
    w = int(tw + pad_x * 2)
    h = int(th + pad_y * 2)
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    od.rounded_rectangle([x, y, x + w, y + h], radius=h // 2, fill=bg)
    img.alpha_composite(overlay)
    d2 = ImageDraw.Draw(img)
    d2.text((x + pad_x, y + pad_y - bbox[1]), text, font=font, fill=fg)
    return w, h


def gradient_base(w: int, h: int, c1, c2, glow_rgb, glow_center=(0.76, 0.22), glow_radius=0.8) -> Image.Image:
    try:
        import numpy as np

        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        u = xx / max(w - 1, 1)
        v = yy / max(h - 1, 1)
        t = np.clip(u * 0.62 + v * 0.38, 0.0, 1.0)
        t = t * t * (3.0 - 2.0 * t)
        a = np.array(c1, dtype=np.float32)
        b = np.array(c2, dtype=np.float32)
        img = a[None, None, :] + (b - a)[None, None, :] * t[:, :, None]
        aspect = w / h
        gx, gy = glow_center
        dx = (u - gx) * aspect
        dy = v - gy
        dist = np.sqrt(dx * dx + dy * dy) / glow_radius
        glow = np.clip(1.0 - dist, 0.0, 1.0) ** 2.2
        g = np.array(glow_rgb, dtype=np.float32)
        img = img + (g[None, None, :] - img) * (glow[:, :, None] * 0.55)
        dx2 = (u - 0.1) * aspect
        dy2 = v - 0.98
        dist2 = np.sqrt(dx2 * dx2 + dy2 * dy2) / 0.62
        glow2 = np.clip(1.0 - dist2, 0.0, 1.0) ** 2.4
        img = img + (g[None, None, :] * 0.55 - img) * (glow2[:, :, None] * 0.22)
        step = max(34, w // 22)
        line_mask = (((xx.astype(np.int32) + yy.astype(np.int32)) % step) < 2).astype(np.float32)
        img = img + (255.0 - img) * (line_mask[:, :, None] * 0.05)
        vx = (u - 0.5) * 2.0
        vy = (v - 0.5) * 2.0
        vig = np.clip(1.0 - 0.3 * (vx * vx + vy * vy), 0.5, 1.0)
        img = img * vig[:, :, None]
        arr = np.clip(img, 0, 255).astype(np.uint8)
        return Image.fromarray(arr, "RGB")
    except Exception:
        img = Image.new("RGB", (w, h))
        px = img.load()
        for y in range(h):
            for x in range(w):
                t = (x / max(w - 1, 1)) * 0.62 + (y / max(h - 1, 1)) * 0.38
                px[x, y] = lerp_rgb(c1, c2, t)
        return img


def bottom_shade(img: Image.Image, height: int, max_alpha: int = 205) -> Image.Image:
    w, h = img.size
    shade = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shade)
    for i in range(height):
        a = int(max_alpha * (i / height) ** 1.5)
        sd.line([(0, h - height + i), (w, h - height + i)], fill=(6, 8, 14, a))
    return Image.alpha_composite(img, shade)


def make_mashup_cover(card: dict, games: list[dict], out_path: Path) -> None:
    W, H = COVER_SIZE
    slug = card["slug"]
    c1, c2, accent = pick_palette("mashup:" + slug)
    accent_rgb = hex_to_rgb(accent)
    base = gradient_base(W, H, hex_to_rgb(c1), hex_to_rgb(c2), accent_rgb, glow_center=(0.76, 0.22), glow_radius=0.82)
    img = bottom_shade(base.convert("RGBA"), 360, 210)
    draw = ImageDraw.Draw(img)

    badge_font = load_font(FONT_BOLD, 20)
    draw_pill(img, 64, 52, "MASHFORGE", badge_font, bg=(255, 255, 255, 235), fg=(14, 16, 22, 255), pad_x=16, pad_y=9)
    draw = ImageDraw.Draw(img)

    kind = "MASHUP" if len(games) > 1 else "MOD"
    kfont = load_font(FONT_BOLD, 20)
    kw = text_width(draw, kind, kfont)
    draw.text((W - 64 - kw, 62), kind, font=kfont, fill=(255, 255, 255))

    title = " ".join((card.get("title") or slug).split())
    lines, font = fit_text_block(draw, title, FONT_BLACK, 104, 44, W - 128, 3)
    line_h = int(font.size * 1.08)

    game_names = [g.get("shortName") or g.get("name") or g["slug"] for g in games]
    games_text = "  ×  ".join(game_names)
    gfont = load_font(FONT_SEMI, 32)
    glines = wrap_text(draw, games_text, gfont, W - 128, max_lines=2)
    gline_h = 42

    mp = (card.get("play") or {}).get("multiplayer")
    pill_text = None
    if mp:
        try:
            max_players = int(mp.get("maxPlayers") or 2)
        except Exception:
            max_players = 2
        pill_text = f"MULTIPLAYER  ·  UP TO {max_players} PLAYERS"
    pill_font = load_font(FONT_BOLD, 19)
    pill_h = 46 if pill_text else 0

    total_h = len(lines) * line_h + 14 + len(glines) * gline_h + (18 + pill_h if pill_text else 0)
    y = H - 56 - total_h
    for ln in lines:
        draw_text_shadow(draw, (64, y), ln, font, fill=(255, 255, 255), shadow=(0, 0, 0), offset=(0, 5))
        y += line_h
    y += 14
    game_color = lerp_rgb(accent_rgb, (255, 255, 255), 0.55)
    for ln in glines:
        draw_text_shadow(draw, (66, y), ln, gfont, fill=game_color, shadow=(0, 0, 0), offset=(0, 3))
        y += gline_h
    if pill_text:
        y += 18
        draw_pill(img, 64, y, pill_text, pill_font, bg=accent_rgb + (240,), fg=(10, 12, 18, 255), pad_x=18, pad_y=10)

    save_jpeg(img.convert("RGB"), out_path)


def game_initials(game: dict) -> str:
    stop = {"the", "of", "a", "an", "and", "in", "to", "for", "edition", "special", "legacy", "custom", "remastered", "classic", "definitive", "enhanced"}
    name = game.get("shortName") or game.get("name") or game.get("slug") or "?"
    words = [re.sub(r"[^A-Za-z0-9]", "", w) for w in re.split(r"[\s:\-–—/]+", name)]
    words = [w for w in words if w]
    sig = [w for w in words if w.lower() not in stop and not w.isdigit()]
    if len(sig) >= 2:
        return (sig[0][0] + sig[1][0]).upper()
    if len(sig) == 1:
        w = sig[0]
        return w[:2].upper() if len(w) >= 2 else w.upper()
    return name[:2].upper()


def make_game_cover(game: dict, out_path: Path) -> None:
    W, H = GAME_COVER_SIZE
    slug = game["slug"]
    c1, c2, accent = pick_palette("game:" + slug)
    accent_rgb = hex_to_rgb(accent)
    base = gradient_base(W, H, hex_to_rgb(c1), hex_to_rgb(c2), accent_rgb, glow_center=(0.5, 0.36), glow_radius=0.62)
    img = bottom_shade(base.convert("RGBA"), 320, 205)

    cx, cy, r = W // 2, 356, 166
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    od.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 255, 255, 24), outline=accent_rgb + (235,), width=6)
    od.ellipse([cx - r + 18, cy - r + 18, cx + r - 18, cy + r - 18], outline=(255, 255, 255, 70), width=2)
    img = Image.alpha_composite(img, overlay)
    draw = ImageDraw.Draw(img)

    initials = game_initials(game)
    ifont = load_font(FONT_BLACK, 150 if len(initials) <= 2 else 116)
    tw = text_width(draw, initials, ifont)
    bbox = ifont.getbbox(initials)
    th = bbox[3] - bbox[1]
    draw_text_shadow(draw, (int(cx - tw / 2), int(cy - th / 2 - bbox[1])), initials, ifont, fill=(255, 255, 255), shadow=(0, 0, 0), offset=(0, 6))

    lf = load_font(FONT_BOLD, 18)
    label = "MASHFORGE"
    lw = text_width(draw, label, lf)
    draw.text((int((W - lw) / 2), 44), label, font=lf, fill=(235, 240, 250))

    short = " ".join((game.get("shortName") or game.get("name") or slug).split())
    lines, font = fit_text_block(draw, short, FONT_BLACK, 54, 28, W - 80, 3)
    line_h = int(font.size * 1.1)
    full = " ".join((game.get("name") or "").split())
    ff = load_font(FONT_REG, 20)
    flines = wrap_text(draw, full, ff, W - 96, max_lines=2) if full and full.lower() != short.lower() else []
    fh = 28
    total = len(lines) * line_h + (12 + len(flines) * fh if flines else 0)
    y = H - 56 - total
    for ln in lines:
        lw = text_width(draw, ln, font)
        draw_text_shadow(draw, (int((W - lw) / 2), int(y)), ln, font, fill=(255, 255, 255), shadow=(0, 0, 0), offset=(0, 4))
        y += line_h
    if flines:
        y += 12
        for ln in flines:
            lw = text_width(draw, ln, ff)
            draw.text((int((W - lw) / 2), int(y)), ln, font=ff, fill=(226, 232, 240))
            y += fh

    save_jpeg(img.convert("RGB"), out_path)


# --------------------------------------------------------------------------------------
# Data loading & selection
# --------------------------------------------------------------------------------------


def load_json(path: Path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def load_catalog_genres(catalog_path: Path) -> dict[str, list[str]]:
    """Map mashup slug -> genre list from the archived catalog.json (first entry with genres)."""
    out: dict[str, list[str]] = {}
    if not catalog_path.exists():
        return out
    try:
        entries = load_json(catalog_path)
    except Exception:
        return out
    if not isinstance(entries, list):
        return out
    for e in entries:
        if not isinstance(e, dict):
            continue
        slug = e.get("slug")
        genres = e.get("genres") or []
        if slug and genres and slug not in out:
            out[slug] = [str(g) for g in genres]
    return out


def select_cards(cards: list[dict]) -> list[dict]:
    by_slug = {c["slug"]: c for c in cards}
    ranked = sorted(cards, key=lambda c: (-(c.get("installs") or 0), c["slug"]))
    top_installs = [c["slug"] for c in ranked[:TOP_INSTALLS]]
    mp_cards = [c for c in cards if (c.get("play") or {}).get("multiplayer")]
    top_mp = [c["slug"] for c in sorted(mp_cards, key=lambda c: (-(c.get("installs") or 0), c["slug"]))[:TOP_MULTIPLAYER]]

    selected: list[str] = []

    def add(slug: str) -> None:
        if slug in by_slug and slug not in selected:
            selected.append(slug)

    for s in top_installs:
        add(s)
    for s in top_mp:
        add(s)
    for s in REQUIRED_SLUGS:
        add(s)

    single_count = sum(1 for s in selected if len(by_slug[s].get("games") or []) == 1)
    for c in ranked:
        if single_count >= MIN_SINGLE_GAME_MODS:
            break
        if len(c.get("games") or []) == 1 and c["slug"] not in selected:
            add(c["slug"])
            single_count += 1

    for c in ranked:
        if len(selected) >= TARGET_SELECTED:
            break
        add(c["slug"])

    return [by_slug[s] for s in selected]


# --------------------------------------------------------------------------------------
# Media tasks
# --------------------------------------------------------------------------------------


def cover_candidate_urls(card: dict) -> list[str]:
    cu = (card.get("coverUrl") or "").strip()
    if not cu:
        return []
    urls = [melty_url(cu)]
    stripped = cu.rstrip("/")
    if stripped.endswith("/poster"):
        urls.append(melty_url(stripped[: -len("/poster")]))
    return urls


def video_urls(card: dict) -> list[str]:
    out = []
    for m in card.get("previewMedia") or []:
        if m.get("kind") != "video" or not m.get("url"):
            continue
        u = m["url"]
        if "?" not in u:
            u = u + "?preview=1"
        elif "preview=" not in u:
            u = u + "&preview=1"
        out.append(melty_url(u))
    return out


def extra_image_urls(card: dict) -> list[str]:
    cover_base = base_media_url(card.get("coverUrl") or "")
    out: list[str] = []
    seen: set[str] = set()
    for m in card.get("previewMedia") or []:
        if m.get("kind") != "image" or not m.get("url"):
            continue
        u = m["url"]
        b = base_media_url(u)
        if b == cover_base or b in seen:
            continue
        seen.add(b)
        out.append(melty_url(u))
    return out


def game_cover_urls(game: dict) -> list[tuple[str, str]]:
    """Returns [(source_label, url), ...] in priority order."""
    urls: list[tuple[str, str]] = []
    sid = game.get("steamAppId")
    if sid:
        urls.append(("steam", f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{sid}/library_600x900_2x.jpg"))
        urls.append(("steam", f"https://cdn.cloudflare.steamstatic.com/steam/apps/{sid}/library_600x900.jpg"))
    name = game.get("name") or game.get("shortName") or game["slug"]
    urls.append(("mashforge", f"{MELTY_BASE}/api/game-assets/{quote(name, safe='')}?type=cover"))
    return urls


def task_cover(card: dict, games: list[dict], force: bool, manifest: dict) -> dict:
    slug = card["slug"]
    rel = f"covers/{slug}.jpg"
    out = COVERS_DIR / f"{slug}.jpg"
    entry = manifest.get(rel)
    if not force and is_valid_jpeg(out, COVER_SIZE):
        if entry and entry.get("source") == "generated":
            return {"slug": slug, "status": "generated", "cached": True, "url": None, "reason": entry.get("reason"), "manifest": entry}
        return {"slug": slug, "status": "downloaded", "cached": True, "url": (entry or {}).get("url"), "manifest": entry or {"source": "downloaded"}}
    errors = []
    for url in cover_candidate_urls(card):
        res = http_get(url, timeout=(10, 30), retries=1)
        if not res.get("ok"):
            errors.append(f"{url}: {res.get('error')}")
            continue
        img = try_open_image(res["data"], 160, 90)
        if img is None:
            errors.append(f"{url}: not a usable image ({res.get('content_type')})")
            continue
        try:
            save_jpeg(crop_resize(img, COVER_SIZE), out)
            return {"slug": slug, "status": "downloaded", "cached": False, "url": url, "manifest": {"source": "downloaded", "url": url}}
        except Exception as exc:
            errors.append(f"{url}: save failed ({exc})")
    try:
        make_mashup_cover(card, games, out)
    except Exception as exc:
        return {"slug": slug, "status": "failed", "cached": False, "url": None, "error": f"generation failed: {exc}", "errors": errors}
    reason = "; ".join(errors) or "no coverUrl"
    return {"slug": slug, "status": "generated", "cached": False, "url": None, "errors": errors, "reason": reason, "manifest": {"source": "generated", "reason": reason}}


def task_game_cover(game: dict, force: bool, manifest: dict) -> dict:
    slug = game["slug"]
    rel = f"games/{slug}.jpg"
    out = GAMES_DIR / f"{slug}.jpg"
    entry = manifest.get(rel)
    if not force and is_valid_jpeg(out, GAME_COVER_SIZE):
        if entry and entry.get("source") == "generated":
            return {"slug": slug, "status": "generated", "cached": True, "source": "generated", "url": None, "reason": entry.get("reason"), "manifest": entry}
        return {"slug": slug, "status": "downloaded", "cached": True, "source": (entry or {}).get("source"), "url": (entry or {}).get("url"), "manifest": entry or {"source": "downloaded"}}
    errors = []
    for source, url in game_cover_urls(game):
        res = http_get(url, timeout=(10, 30), retries=1)
        if not res.get("ok"):
            errors.append(f"{url}: {res.get('error')}")
            continue
        ctype = res.get("content_type") or ""
        if "svg" in ctype or res["data"][:200].lstrip().startswith(b"<svg") or b"<svg" in res["data"][:200]:
            errors.append(f"{url}: placeholder SVG returned")
            continue
        img = try_open_image(res["data"], 100, 140)
        if img is None:
            errors.append(f"{url}: not a usable image ({ctype})")
            continue
        try:
            save_jpeg(crop_resize(img, GAME_COVER_SIZE), out)
            return {"slug": slug, "status": "downloaded", "cached": False, "source": source, "url": url, "manifest": {"source": source, "url": url}}
        except Exception as exc:
            errors.append(f"{url}: save failed ({exc})")
    try:
        make_game_cover(game, out)
    except Exception as exc:
        return {"slug": slug, "status": "failed", "cached": False, "source": None, "url": None, "error": f"generation failed: {exc}", "errors": errors}
    reason = "; ".join(errors) or "no source"
    return {"slug": slug, "status": "generated", "cached": False, "source": "generated", "url": None, "errors": errors, "reason": reason, "manifest": {"source": "generated", "reason": reason}}


def task_preview(card: dict, force: bool, manifest: dict) -> dict:
    slug = card["slug"]
    rel = f"previews/{slug}.mp4"
    out = PREVIEWS_DIR / f"{slug}.mp4"
    if not force and is_valid_mp4(out):
        entry = manifest.get(rel) or {"source": "downloaded"}
        return {"slug": slug, "status": "downloaded", "cached": True, "url": entry.get("url"), "size": out.stat().st_size, "manifest": entry}
    errors = []
    too_large = []
    for url in video_urls(card):
        res = http_get(url, timeout=(10, 45), max_bytes=MAX_PREVIEW_BYTES, retries=1)
        if res.get("too_large"):
            too_large.append(f"{url}: {res.get('error')}")
            continue
        if not res.get("ok"):
            errors.append(f"{url}: {res.get('error')}")
            continue
        data = res["data"]
        if not looks_like_mp4(data, res.get("content_type") or ""):
            errors.append(f"{url}: not an mp4 ({res.get('content_type')}, {len(data)} bytes)")
            continue
        try:
            out.parent.mkdir(parents=True, exist_ok=True)
            tmp = out.with_suffix(out.suffix + ".tmp")
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, out)
            return {"slug": slug, "status": "downloaded", "cached": False, "url": url, "size": len(data), "manifest": {"source": "downloaded", "url": url}}
        except Exception as exc:
            errors.append(f"{url}: write failed ({exc})")
    if too_large and not errors:
        return {"slug": slug, "status": "skipped", "cached": False, "url": None, "reason": "; ".join(too_large)}
    return {"slug": slug, "status": "failed", "cached": False, "url": None, "reason": "; ".join(errors) or "; ".join(too_large) or "no video url"}


def task_gallery_card(card: dict, extras: list[str], force: bool, manifest: dict) -> dict:
    slug = card["slug"]
    saved: list[str] = []
    failures: list[dict] = []
    manifest_entries: dict[str, dict] = {}
    cached = 0
    for idx, url in enumerate(extras[:MAX_GALLERY_PER_CARD], start=1):
        rel = f"gallery/{slug}-{idx}.jpg"
        out = GALLERY_DIR / f"{slug}-{idx}.jpg"
        if not force and is_valid_jpeg(out, COVER_SIZE):
            saved.append(f"/media/gallery/{slug}-{idx}.jpg")
            cached += 1
            continue
        res = http_get(url, timeout=(10, 30), retries=1)
        if not res.get("ok"):
            failures.append({"kind": "gallery", "slug": slug, "url": url, "reason": res.get("error") or "download failed"})
            continue
        img = try_open_image(res["data"], 160, 90)
        if img is None:
            failures.append({"kind": "gallery", "slug": slug, "url": url, "reason": f"not a usable image ({res.get('content_type')})"})
            continue
        try:
            save_jpeg(crop_resize(img, COVER_SIZE), out)
            saved.append(f"/media/gallery/{slug}-{idx}.jpg")
            manifest_entries[rel] = {"source": "downloaded", "url": url}
        except Exception as exc:
            failures.append({"kind": "gallery", "slug": slug, "url": url, "reason": f"save failed: {exc}"})
    return {"slug": slug, "saved": saved, "failures": failures, "manifest_entries": manifest_entries, "cached": cached == len(saved) and bool(saved)}


# --------------------------------------------------------------------------------------
# Catalog construction
# --------------------------------------------------------------------------------------


def build_games(cards: list[dict]) -> list[dict]:
    games: dict[str, dict] = {}
    for card in cards:
        for g in card.get("games") or []:
            slug = g.get("slug")
            if not slug or slug in games:
                continue
            steam_id = g.get("steamAppId")
            steam_id = str(steam_id).strip() if steam_id not in (None, "") else None
            store_url = g.get("storeUrl") or (f"https://store.steampowered.com/app/{steam_id}/" if steam_id else None)
            games[slug] = {
                "slug": slug,
                "name": g.get("name") or g.get("shortName") or slug,
                "shortName": g.get("shortName") or g.get("name") or slug,
                "steamAppId": steam_id,
                "cover": f"/media/games/{slug}.jpg",
                "storeUrl": store_url,
                "source": "catalog",
            }
    return sorted(games.values(), key=lambda g: (g["name"].lower(), g["slug"]))


def derive_genres(card: dict, games: list[dict], mp: dict | None, catalog_genres: list[str]) -> list[str]:
    primary: list[str] = []

    def add(lst: list[str], g: str) -> None:
        if g in GENRE_VOCAB and g not in lst:
            lst.append(g)

    for g in catalog_genres:
        add(primary, CATALOG_GENRE_MAP.get(g, g))
    text = " ".join(
        [card.get("tagline") or "", card.get("title") or ""]
        + [f"{g.get('name', '')} {g.get('shortName', '')} {g.get('slug', '')}" for g in games]
    ).lower()
    for genre, kws in GENRE_KEYWORDS:
        if any(re.search(r"\b" + re.escape(k), text) for k in kws):
            add(primary, genre)

    out = primary[:2]
    if mp:
        add(out, "co-op" if int(mp.get("maxPlayers") or 2) <= 4 else "multiplayer")
        add(out, "multiplayer")
    for g in primary:
        if len(out) >= 3:
            break
        add(out, g)
    if not out:
        add(out, "action" if len(games) > 1 else "adventure")
    return out[:3]


def build_description(card: dict, games: list[dict], mp: dict | None) -> str:
    tagline = ensure_sentence(clean_tagline(card.get("tagline") or ""))
    names = [g["name"] for g in games]
    if len(names) >= 2:
        joined = ", ".join(names[:-1]) + " and " + names[-1]
        second = f"Combines {joined} into one playable mashup, with the recipe handling files, setup, and launch."
    else:
        second = f"A single-game mod for {names[0]} that reshapes the base game with a custom recipe."
    parts = [p for p in [tagline, second] if p]
    if mp:
        max_players = int(mp.get("maxPlayers") or 2)
        if mp.get("publicRooms"):
            parts.append(f"Multiplayer supports up to {max_players} players with public rooms you can join from MashForge Net.")
        else:
            parts.append(f"Multiplayer supports up to {max_players} players through invite links and lobby codes on MashForge Net.")
    return " ".join(parts)


def build_recipe(card: dict, games: list[dict], mp: dict | None) -> dict:
    slug = card["slug"]
    rng = random.Random(f"recipe:{slug}")
    title = card.get("title") or slug
    a = games[0]["slug"]
    b = games[1]["slug"] if len(games) > 1 else None
    game_names = [g["shortName"] or g["name"] for g in games]
    joined_names = " + ".join(game_names)

    n_files = rng.randint(4, 8)
    pool = [
        "recipe.json",
        "manifest.json",
        f"patches/{slug}-core.patch",
        f"patches/{a}-bridge.patch",
        f"content/{slug}/pack-01.pak",
        f"content/{slug}/assets.bundle",
        f"content/{slug}/audio.bnk",
        f"content/{slug}/textures-hd.pak",
        f"config/{slug}.ini",
        f"config/{slug}-controls.json",
        f"shaders/{slug}-reshade.ini",
        f"scripts/{slug}-bootstrap.ps1",
        f"locales/{slug}-en.json",
        f"maps/{slug}-arena.bin",
    ]
    if b:
        pool.append(f"patches/{b}-bridge.patch")
        pool.append(f"content/{slug}/{b}-compat.pak")
    # Always keep recipe.json + manifest.json, then sample the rest deterministically.
    rest = [p for p in pool if p not in ("recipe.json", "manifest.json")]
    rng.shuffle(rest)
    paths = ["recipe.json", "manifest.json"] + rest[: max(2, n_files - 2)]
    paths = paths[:8]

    # Total size between 40 MB and 1.2 GB, deterministic per slug.
    min_total = 40 * 1024 * 1024
    max_total = 1200 * 1024 * 1024
    base_mb = 48 + (sha_bytes("size", slug)[0] / 255.0) * 520  # 48..568 MB
    if mp:
        base_mb *= 1.15
    total = int(min(max(base_mb * 1024 * 1024, min_total), max_total))
    # recipe.json / manifest.json are small metadata files; the rest carry the payload.
    meta_sizes = {"recipe.json": rng.randint(2048, 8192), "manifest.json": rng.randint(4096, 16384)}
    payload_paths = [p for p in paths if p not in meta_sizes]
    payload_total = max(total - sum(meta_sizes.values()), 1024 * 1024)
    weights = [rng.uniform(0.35, 1.0) for _ in payload_paths]
    wsum = sum(weights)
    payload_sizes = [max(4096, int(payload_total * w / wsum)) for w in weights]
    payload_sizes[-1] += payload_total - sum(payload_sizes)
    size_map = dict(zip(payload_paths, payload_sizes))
    size_map.update(meta_sizes)
    files = [{"path": p, "sizeBytes": int(size_map[p])} for p in paths]
    size_bytes = sum(f["sizeBytes"] for f in files)

    steps = [
        {
            "id": "check",
            "label": "Checking game files",
            "detail": f"Verifying {joined_names} installs and versions match the recipe requirements.",
            "durationMs": rng.randint(400, 900),
        },
        {
            "id": "download",
            "label": "Grabbing files",
            "detail": f"Downloading {len(files)} recipe files ({human_size(size_bytes)}) from the MashForge catalog.",
            "durationMs": rng.randint(400, 900),
        },
        {
            "id": "apply",
            "label": "Applying recipe",
            "detail": f"Patching {game_names[0]} and wiring {game_names[1]} content into the mashup." if b else f"Patching {game_names[0]} with the {title} mod files.",
            "durationMs": rng.randint(400, 900),
        },
        {
            "id": "verify",
            "label": "Setting things up",
            "detail": "Checking file hashes, writing configs, and preparing the launch profile.",
            "durationMs": rng.randint(400, 900),
        },
        {
            "id": "launch",
            "label": "Ready to play",
            "detail": f"Everything is set. Launching {title}.",
            "durationMs": rng.randint(400, 900),
        },
    ]

    play = card.get("play") or {}
    needs_src = play.get("needs") or []
    needs = []
    seen_needs = set()
    for n in needs_src:
        if not isinstance(n, dict) or not n.get("slug") or n["slug"] in seen_needs:
            continue
        seen_needs.add(n["slug"])
        needs.append({"slug": n["slug"], "version": n.get("version") or None})
    if not needs:
        for g in games:
            needs.append({"slug": g["slug"], "version": None})

    first_launch = play.get("firstLaunch")
    if isinstance(first_launch, str):
        first_launch = " ".join(first_launch.split()) or None
    else:
        first_launch = None

    return {
        "steps": steps,
        "files": files,
        "sizeBytes": size_bytes,
        "firstLaunch": first_launch,
        "needs": needs,
        "mode": play.get("mode") or "installed",
    }


def build_catalog_entry(card: dict, games_by_slug: dict[str, dict], catalog_genres: dict[str, list[str]], media: dict) -> dict:
    slug = card["slug"]
    games = [games_by_slug[g["slug"]] for g in card.get("games") or [] if g.get("slug") in games_by_slug]
    catalog_games = [dict(g, installed=False) for g in games]

    creator_raw = card.get("creator") or {}
    creator_name = clean_creator_name(creator_raw.get("name") or "")
    creator_id = creator_raw.get("id") or f"creator-{slugify(creator_name)}"
    h = sha_bytes("avatar", creator_id, creator_name)
    creator = {
        "id": creator_id,
        "name": creator_name,
        "handle": slugify(creator_name),
        "avatarColor": AVATAR_COLORS[h[0] % len(AVATAR_COLORS)],
        "avatarEmoji": AVATAR_EMOJIS[h[1] % len(AVATAR_EMOJIS)],
    }

    play = card.get("play") or {}
    mp_raw = play.get("multiplayer")
    mp = None
    if isinstance(mp_raw, dict):
        try:
            max_players = int(mp_raw.get("maxPlayers") or 2)
        except Exception:
            max_players = 2
        max_players = max(2, min(256, max_players))
        mp = {
            "maxPlayers": max_players,
            "connects": bool(mp_raw.get("connects", False)),
            "publicRooms": bool(mp_raw.get("publicRooms", False)),
        }

    stars_raw = card.get("stars")
    try:
        stars = float(stars_raw) if stars_raw is not None else 4.0
    except Exception:
        stars = 4.0
    stars = round(max(0.0, min(5.0, stars)), 1)

    try:
        installs = int(card.get("installs") or 0)
    except Exception:
        installs = 0

    tagline = clean_tagline(card.get("tagline") or "") or f"{card.get('title') or slug} — a MashForge mashup."

    gallery = list(media["gallery"].get(slug, []))
    preview_video = f"/media/previews/{slug}.mp4" if slug in media["previews"] else None

    return {
        "id": card.get("id") or f"mashup-{slug}",
        "slug": slug,
        "title": " ".join((card.get("title") or slug).split()),
        "tagline": tagline,
        "description": build_description(card, games, mp),
        "creator": creator,
        "games": catalog_games,
        "cover": f"/media/covers/{slug}.jpg",
        "previewVideo": preview_video,
        "gallery": gallery,
        "version": str(card.get("version") or "1.0.0"),
        "stars": stars,
        "installs": installs,
        "publishedAt": card.get("publishedAt") or "2026-10-01T00:00:00.000Z",
        "updatedAt": card.get("updatedAt") or card.get("publishedAt") or "2026-10-01T00:00:00.000Z",
        "multiplayer": mp,
        "genres": derive_genres(card, games, mp, catalog_genres.get(slug, [])),
        "featured": slug in FEATURED_SLUGS,
        "launchPick": slug in LAUNCH_PICK_SLUGS,
        "recipe": build_recipe(card, games, mp),
        "source": "catalog",
        "status": "live",
        "remixOf": None,
        "userCreated": False,
    }


# --------------------------------------------------------------------------------------
# Main build
# --------------------------------------------------------------------------------------


def run_pool(fn, items, workers: int, label: str):
    results = []
    if not items:
        return results
    with ThreadPoolExecutor(max_workers=max(1, min(workers, len(items)))) as ex:
        futures = {ex.submit(fn, item): item for item in items}
        for fut in as_completed(futures):
            item = futures[fut]
            try:
                results.append(fut.result())
            except Exception as exc:
                results.append({"slug": item.get("slug") if isinstance(item, dict) else str(item), "status": "failed", "error": f"{type(exc).__name__}: {exc}"})
    log(f"  {label}: {len(results)} tasks finished")
    return results


def build(args) -> int:
    t0 = time.time()
    cards_path = Path(args.cards)
    catalog_path = Path(args.catalog)
    if not cards_path.exists():
        log(f"ERROR: cards.json not found at {cards_path}")
        return 2
    cards = load_json(cards_path)
    if not isinstance(cards, list) or not cards:
        log(f"ERROR: {cards_path} did not contain a card list")
        return 2
    catalog_genres = load_catalog_genres(catalog_path)

    for d in (COVERS_DIR, PREVIEWS_DIR, GALLERY_DIR, GAMES_DIR, SEED_DIR):
        d.mkdir(parents=True, exist_ok=True)

    selected = select_cards(cards)
    selected_slugs = [c["slug"] for c in selected]
    by_slug = {c["slug"]: c for c in selected}
    games_list = build_games(selected)
    games_by_slug = {g["slug"]: g for g in games_list}
    log(f"Selected {len(selected)} mashups, {len(games_list)} unique games")

    failures: list[dict] = []
    skipped: list[dict] = []

    manifest_path = MEDIA_DIR / ".build-manifest.json"
    manifest: dict = {}
    if manifest_path.exists():
        try:
            loaded = load_json(manifest_path)
            if isinstance(loaded, dict):
                manifest = loaded
        except Exception:
            manifest = {}

    # ---- 1. Covers ----------------------------------------------------------------
    log("Covers...")
    cover_items = [(c, [games_by_slug[g["slug"]] for g in c.get("games") or [] if g.get("slug") in games_by_slug]) for c in selected]
    cover_results = []
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(task_cover, c, gs, args.force, manifest): c for c, gs in cover_items}
        for fut in as_completed(futs):
            c = futs[fut]
            try:
                cover_results.append(fut.result())
            except Exception as exc:
                cover_results.append({"slug": c["slug"], "status": "failed", "cached": False, "error": f"{type(exc).__name__}: {exc}"})
    covers_ok = {r["slug"] for r in cover_results if r.get("status") in ("downloaded", "generated")}
    for r in cover_results:
        if r.get("manifest"):
            manifest[f"covers/{r['slug']}.jpg"] = r["manifest"]
        if r.get("status") == "failed":
            failures.append({"kind": "cover", "slug": r["slug"], "url": None, "reason": r.get("error") or "failed"})
        elif r.get("status") == "generated":
            reason = r.get("reason") or ("; ".join(r.get("errors") or []) or "no coverUrl")
            failures.append({"kind": "cover", "slug": r["slug"], "url": None, "reason": "generated fallback: " + reason})
    log(f"  covers ready: {len(covers_ok)}/{len(selected)} (downloaded={sum(1 for r in cover_results if r.get('status')=='downloaded' and not r.get('cached'))}, generated={sum(1 for r in cover_results if r.get('status')=='generated')}, cached={sum(1 for r in cover_results if r.get('cached'))})")

    # ---- 2. Game covers -----------------------------------------------------------
    log("Game covers...")
    game_results = run_pool(lambda g: task_game_cover(g, args.force, manifest), games_list, args.workers, "game covers")
    for r in game_results:
        if r.get("manifest"):
            manifest[f"games/{r['slug']}.jpg"] = r["manifest"]
        if r.get("status") == "failed":
            failures.append({"kind": "game-cover", "slug": r["slug"], "url": None, "reason": r.get("error") or "failed"})
        elif r.get("status") == "generated":
            reason = r.get("reason") or ("; ".join(r.get("errors") or []) or "no source")
            failures.append({"kind": "game-cover", "slug": r["slug"], "url": None, "reason": "generated fallback: " + reason})
    log(f"  game covers ready: {sum(1 for r in game_results if r.get('status') in ('downloaded','generated'))}/{len(games_list)} (downloaded={sum(1 for r in game_results if r.get('status')=='downloaded' and not r.get('cached'))}, generated={sum(1 for r in game_results if r.get('status')=='generated')}, cached={sum(1 for r in game_results if r.get('cached'))})")

    # ---- 3. Previews --------------------------------------------------------------
    log("Previews...")
    launch_order = [c for c in selected if c["slug"] in LAUNCH_PICK_SLUGS]
    rest_order = [c for c in selected if c["slug"] not in LAUNCH_PICK_SLUGS]
    preview_candidates = [c for c in launch_order + rest_order if video_urls(c)]
    preview_results: dict[str, dict] = {}
    for c in preview_candidates:
        out = PREVIEWS_DIR / f"{c['slug']}.mp4"
        if not args.force and is_valid_mp4(out):
            rel = f"previews/{c['slug']}.mp4"
            entry = manifest.get(rel) or {"source": "downloaded"}
            preview_results[c["slug"]] = {"slug": c["slug"], "status": "downloaded", "cached": True, "url": entry.get("url"), "size": out.stat().st_size, "manifest": entry}
    pending = [c for c in preview_candidates if c["slug"] not in preview_results]
    slots = MAX_PREVIEWS - len(preview_results)
    idx = 0
    while slots > 0 and idx < len(pending):
        wave = pending[idx: idx + slots]
        idx += len(wave)
        with ThreadPoolExecutor(max_workers=max(1, min(args.workers, len(wave)))) as ex:
            wave_results = list(ex.map(lambda c: task_preview(c, args.force, manifest), wave))
        for c, r in zip(wave, wave_results):
            if r.get("status") == "downloaded":
                preview_results[c["slug"]] = r
                if r.get("manifest"):
                    manifest[f"previews/{c['slug']}.mp4"] = r["manifest"]
                slots -= 1
            elif r.get("status") == "skipped":
                skipped.append({"kind": "preview", "slug": c["slug"], "url": None, "reason": r.get("reason") or "too large"})
            else:
                failures.append({"kind": "preview", "slug": c["slug"], "url": None, "reason": r.get("reason") or "failed"})
    preview_slugs = [c["slug"] for c in preview_candidates if c["slug"] in preview_results]
    log(f"  previews ready: {len(preview_slugs)} (downloaded={sum(1 for s in preview_slugs if not preview_results[s].get('cached'))}, cached={sum(1 for s in preview_slugs if preview_results[s].get('cached'))}, skipped={sum(1 for s in skipped if s['kind']=='preview')})")

    # ---- 4. Gallery ---------------------------------------------------------------
    log("Gallery...")
    gallery_plan = []
    for c in selected:
        extras = extra_image_urls(c)
        if extras:
            gallery_plan.append((c, extras))
        if len(gallery_plan) >= MAX_GALLERY_CARDS:
            break
    gallery_results = []
    if gallery_plan:
        with ThreadPoolExecutor(max_workers=args.workers) as ex:
            futs = {ex.submit(task_gallery_card, c, extras, args.force, manifest): c for c, extras in gallery_plan}
            for fut in as_completed(futs):
                c = futs[fut]
                try:
                    gallery_results.append(fut.result())
                except Exception as exc:
                    gallery_results.append({"slug": c["slug"], "saved": [], "failures": [{"kind": "gallery", "slug": c["slug"], "url": None, "reason": f"{type(exc).__name__}: {exc}"}], "cached": False})
    gallery_map: dict[str, list[str]] = {}
    for r in gallery_results:
        for rel, entry in (r.get("manifest_entries") or {}).items():
            manifest[rel] = entry
        if r.get("saved"):
            gallery_map[r["slug"]] = r["saved"]
        failures.extend(r.get("failures") or [])
    log(f"  gallery: {len(gallery_map)} cards, {sum(len(v) for v in gallery_map.values())} images")

    # ---- 5. Seed JSON -------------------------------------------------------------
    media_state = {
        "previews": preview_results,
        "gallery": gallery_map,
    }
    catalog_entries = [build_catalog_entry(c, games_by_slug, catalog_genres, media_state) for c in selected]

    write_json(SEED_DIR / "games.json", games_list)
    write_json(SEED_DIR / "catalog.json", catalog_entries)
    write_text(MEDIA_DIR / "README.md", MEDIA_README)
    pruned = prune_stale_media(catalog_entries, games_list)
    if pruned:
        log(f"  pruned {pruned} stale media file(s)")
    manifest = {k: v for k, v in manifest.items() if (MEDIA_DIR / k).exists()}
    write_json(manifest_path, dict(sorted(manifest.items())))

    # ---- 6. Report ----------------------------------------------------------------
    def dir_bytes(d: Path) -> int:
        return sum(p.stat().st_size for p in d.rglob("*") if p.is_file()) if d.exists() else 0

    media_bytes = {
        "covers": dir_bytes(COVERS_DIR),
        "previews": dir_bytes(PREVIEWS_DIR),
        "gallery": dir_bytes(GALLERY_DIR),
        "games": dir_bytes(GAMES_DIR),
    }
    total_media_bytes = sum(media_bytes.values())

    def count_status(results, status, cached=None):
        n = 0
        for r in results:
            if r.get("status") != status:
                continue
            if cached is not None and bool(r.get("cached")) != cached:
                continue
            n += 1
        return n

    mp_count = sum(1 for e in catalog_entries if e["multiplayer"])
    single_count = sum(1 for e in catalog_entries if len(e["games"]) == 1)
    with_video = sum(1 for c in selected if video_urls(c))
    report = {
        "counts": {
            "selected": len(selected),
            "catalogEntries": len(catalog_entries),
            "games": len(games_list),
            "multiplayer": mp_count,
            "singleGameMods": single_count,
            "withVideo": with_video,
            "featured": sum(1 for e in catalog_entries if e["featured"]),
            "launchPicks": sum(1 for e in catalog_entries if e["launchPick"]),
            "coversDownloaded": count_status(cover_results, "downloaded", False),
            "coversGenerated": count_status(cover_results, "generated"),
            "coversCached": sum(1 for r in cover_results if r.get("cached")),
            "previewsDownloaded": sum(1 for s in preview_slugs if not preview_results[s].get("cached")),
            "previewsCached": sum(1 for s in preview_slugs if preview_results[s].get("cached")),
            "previewsSkippedTooLarge": sum(1 for s in skipped if s["kind"] == "preview"),
            "previewsFailed": sum(1 for f in failures if f["kind"] == "preview"),
            "galleryCards": len(gallery_map),
            "galleryImages": sum(len(v) for v in gallery_map.values()),
            "gameCoversDownloaded": count_status(game_results, "downloaded", False),
            "gameCoversGenerated": count_status(game_results, "generated"),
            "gameCoversCached": sum(1 for r in game_results if r.get("cached")),
            "totalMediaBytes": total_media_bytes,
            "mediaBytesByKind": media_bytes,
        },
        "selectedSlugs": selected_slugs,
        "featuredSlugs": [e["slug"] for e in catalog_entries if e["featured"]],
        "launchPickSlugs": [e["slug"] for e in catalog_entries if e["launchPick"]],
        "previewSlugs": preview_slugs,
        "gallerySlugs": [e["slug"] for e in catalog_entries if e["gallery"]],
        "failures": failures,
        "skipped": skipped,
    }
    write_json(SEED_DIR / "seed-report.json", report)

    # ---- 7. Verify ----------------------------------------------------------------
    problems = verify_outputs()
    elapsed = time.time() - t0
    log("")
    log("=== MashForge seed build summary ===")
    log(f"  catalog entries : {len(catalog_entries)} (featured {report['counts']['featured']}, launch picks {report['counts']['launchPicks']})")
    log(f"  multiplayer     : {mp_count}   single-game mods: {single_count}   cards with video: {with_video}")
    log(f"  games           : {len(games_list)}")
    log(f"  covers          : {len(covers_ok)}/{len(selected)} (downloaded {report['counts']['coversDownloaded']}, generated {report['counts']['coversGenerated']}, cached {report['counts']['coversCached']})")
    log(f"  previews        : {len(preview_slugs)}/{MAX_PREVIEWS} (downloaded {report['counts']['previewsDownloaded']}, cached {report['counts']['previewsCached']}, skipped {report['counts']['previewsSkippedTooLarge']}, failed {report['counts']['previewsFailed']})")
    log(f"  gallery         : {report['counts']['galleryCards']} cards / {report['counts']['galleryImages']} images")
    log(f"  game covers     : {report['counts']['gameCoversDownloaded'] + report['counts']['gameCoversGenerated'] + report['counts']['gameCoversCached']}/{len(games_list)} (downloaded {report['counts']['gameCoversDownloaded']}, generated {report['counts']['gameCoversGenerated']}, cached {report['counts']['gameCoversCached']})")
    log(f"  media bytes     : {human_size(total_media_bytes)} (covers {human_size(media_bytes['covers'])}, previews {human_size(media_bytes['previews'])}, gallery {human_size(media_bytes['gallery'])}, games {human_size(media_bytes['games'])})")
    log(f"  failures/skips  : {len(failures)} failures, {len(skipped)} skipped")
    log(f"  elapsed         : {elapsed:.1f}s")
    if problems:
        log("  VERIFY PROBLEMS:")
        for p in problems:
            log(f"    - {p}")
        return 1
    log("  verification    : OK")
    return 0


def prune_stale_media(catalog_entries: list[dict], games_list: list[dict]) -> int:
    """Remove media files in the four owned subfolders that are no longer referenced."""
    referenced: set[Path] = set()
    for e in catalog_entries:
        for rel in [e.get("cover"), e.get("previewVideo")] + list(e.get("gallery") or []):
            if rel:
                referenced.add((REPO_ROOT / "public" / rel.lstrip("/")).resolve())
        for g in e.get("games") or []:
            if g.get("cover"):
                referenced.add((REPO_ROOT / "public" / g["cover"].lstrip("/")).resolve())
    for g in games_list:
        if g.get("cover"):
            referenced.add((REPO_ROOT / "public" / g["cover"].lstrip("/")).resolve())
    removed = 0
    for d in (COVERS_DIR, PREVIEWS_DIR, GALLERY_DIR, GAMES_DIR):
        if not d.exists():
            continue
        for f in d.iterdir():
            if not f.is_file():
                continue
            if f.resolve() not in referenced:
                try:
                    f.unlink()
                    removed += 1
                except Exception:
                    pass
    return removed


def verify_outputs() -> list[str]:
    problems: list[str] = []
    try:
        catalog = load_json(SEED_DIR / "catalog.json")
        games = load_json(SEED_DIR / "games.json")
        report = load_json(SEED_DIR / "seed-report.json")
    except Exception as exc:
        return [f"seed JSON failed to parse: {exc}"]

    if not isinstance(catalog, list) or not isinstance(games, list):
        return ["catalog.json / games.json are not arrays"]
    if len(catalog) < 60:
        problems.append(f"catalog has only {len(catalog)} entries (< 60)")
    slugs = [e.get("slug") for e in catalog]
    if len(set(slugs)) != len(slugs):
        problems.append("duplicate slugs in catalog.json")
    game_slugs = {g.get("slug") for g in games}
    if len(game_slugs) != len(games):
        problems.append("duplicate slugs in games.json")

    def check_file(rel: str, label: str) -> None:
        if not rel or not rel.startswith("/media/"):
            problems.append(f"{label}: bad path {rel!r}")
            return
        p = REPO_ROOT / "public" / rel.lstrip("/")
        if not p.exists() or p.stat().st_size == 0:
            problems.append(f"{label}: missing/empty {rel}")

    for g in games:
        for key in ("slug", "name", "shortName", "cover", "source"):
            if key not in g:
                problems.append(f"game {g.get('slug')}: missing {key}")
        check_file(g.get("cover"), f"game {g.get('slug')} cover")
        if g.get("steamAppId") is not None and not isinstance(g.get("steamAppId"), str):
            problems.append(f"game {g.get('slug')}: steamAppId not string/null")

    mp_count = 0
    preview_count = 0
    for e in catalog:
        slug = e.get("slug")
        for key in ("id", "slug", "title", "tagline", "description", "creator", "games", "cover", "previewVideo", "gallery",
                    "version", "stars", "installs", "publishedAt", "updatedAt", "multiplayer", "genres", "featured",
                    "launchPick", "recipe", "source", "status", "remixOf", "userCreated"):
            if key not in e:
                problems.append(f"{slug}: missing field {key}")
        check_file(e.get("cover"), f"{slug} cover")
        if e.get("previewVideo"):
            check_file(e["previewVideo"], f"{slug} previewVideo")
            preview_count += 1
        for gpath in e.get("gallery") or []:
            check_file(gpath, f"{slug} gallery")
        if e.get("multiplayer"):
            mp_count += 1
            mp = e["multiplayer"]
            if not isinstance(mp.get("maxPlayers"), int) or mp["maxPlayers"] < 2:
                problems.append(f"{slug}: bad multiplayer.maxPlayers")
            if not isinstance(mp.get("connects"), bool) or not isinstance(mp.get("publicRooms"), bool):
                problems.append(f"{slug}: bad multiplayer booleans")
        if not e.get("games"):
            problems.append(f"{slug}: no games")
        for g in e.get("games") or []:
            if g.get("slug") not in game_slugs:
                problems.append(f"{slug}: game {g.get('slug')} not in games.json")
            if g.get("installed") is not False or g.get("source") != "catalog":
                problems.append(f"{slug}: game {g.get('slug')} missing installed:false/source:catalog")
            check_file(g.get("cover"), f"{slug} game {g.get('slug')} cover")
        genres = e.get("genres") or []
        if not (1 <= len(genres) <= 3):
            problems.append(f"{slug}: genres count {len(genres)} not in 1..3")
        if len(set(genres)) != len(genres):
            problems.append(f"{slug}: duplicate genres")
        recipe = e.get("recipe") or {}
        steps = recipe.get("steps") or []
        if [s.get("id") for s in steps] != ["check", "download", "apply", "verify", "launch"]:
            problems.append(f"{slug}: recipe steps ids wrong")
        for s in steps:
            if not (400 <= int(s.get("durationMs") or 0) <= 900):
                problems.append(f"{slug}: step {s.get('id')} durationMs out of range")
        files = recipe.get("files") or []
        if not (4 <= len(files) <= 8):
            problems.append(f"{slug}: recipe files count {len(files)} not in 4..8")
        if sum(f.get("sizeBytes", 0) for f in files) != recipe.get("sizeBytes"):
            problems.append(f"{slug}: recipe sizeBytes mismatch")
        if not (40 * 1024 * 1024 <= int(recipe.get("sizeBytes") or 0) <= 1200 * 1024 * 1024):
            problems.append(f"{slug}: recipe sizeBytes out of 40MB..1.2GB range")
        needs = recipe.get("needs") or []
        if not needs:
            problems.append(f"{slug}: recipe needs empty")
        for n in needs:
            if n.get("slug") not in game_slugs:
                problems.append(f"{slug}: need {n.get('slug')} not in games.json")
        if recipe.get("mode") not in ("installed", "standalone"):
            problems.append(f"{slug}: recipe mode {recipe.get('mode')!r}")
        c = e.get("creator") or {}
        for key in ("id", "name", "handle", "avatarColor", "avatarEmoji"):
            if not c.get(key):
                problems.append(f"{slug}: creator missing {key}")
        desc = e.get("description") or ""
        if len(desc) < 40 or not desc.rstrip().endswith((".", "!", "?")):
            problems.append(f"{slug}: description missing/too short")
        if not desc.startswith(e.get("tagline") or ""):
            problems.append(f"{slug}: description does not start with tagline")

    if mp_count < 24:
        problems.append(f"multiplayer entries {mp_count} < 24")
    if preview_count < 8:
        problems.append(f"preview videos {preview_count} < 8")
    single = sum(1 for e in catalog if len(e.get("games") or []) == 1)
    if single < 8:
        problems.append(f"single-game mods {single} < 8")
    featured = sum(1 for e in catalog if e.get("featured"))
    launch = sum(1 for e in catalog if e.get("launchPick"))
    if not (8 <= featured <= 10):
        problems.append(f"featured count {featured} not in 8..10")
    if not (12 <= launch <= 16):
        problems.append(f"launchPick count {launch} not in 12..16")
    if any(e.get("featured") and not e.get("launchPick") for e in catalog):
        problems.append("featured entry is not also a launchPick")
    if not isinstance(report, dict) or "counts" not in report or "selectedSlugs" not in report or "failures" not in report:
        problems.append("seed-report.json missing required keys")
    return problems


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Build MashForge media library and seed catalog")
    parser.add_argument("--cards", default=str(DEFAULT_WAYBACK_DIR / "cards.json"), help="Path to archived cards.json")
    parser.add_argument("--catalog", default=str(DEFAULT_WAYBACK_DIR / "catalog.json"), help="Path to archived catalog.json")
    parser.add_argument("--force", action="store_true", help="Re-download/regenerate media even if valid files exist")
    parser.add_argument("--workers", type=int, default=6, help="Parallel download workers (default 6)")
    parser.add_argument("--verify-only", action="store_true", help="Only verify existing outputs")
    args = parser.parse_args(argv)
    if args.verify_only:
        problems = verify_outputs()
        if problems:
            for p in problems:
                log(f"PROBLEM: {p}")
            return 1
        log("verification: OK")
        return 0
    return build(args)


if __name__ == "__main__":
    sys.exit(main())
