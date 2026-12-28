# MashForge media

Covers, preview clips, gallery stills, and game box art in this folder are local static assets.
Legacy game box art and media were imported for the initial personal build; MashForge Test Lab
cover and gallery art are generated locally. MashForge does not fetch media from any external
backend at runtime. All trademarks, game artwork, and clip content belong to their respective
owners.

- `covers/<slug>.jpg` — 1280x720 mashup covers (downloaded from the launch-era catalog, or
  generated locally with PIL when no cover was archived or the download failed)
- `previews/<slug>.mp4` — short preview clips (3 MB or smaller)
- `gallery/<slug>-N.jpg` — extra 1280x720 screenshots from the launch-era media list
- `games/<slug>.jpg` — 600x900 game box art (Steam CDN, legacy game assets, or generated)

The production seed now ships one built-in test mashup (`mashforge-test-lab`) and 56 game
records. `scripts/build-assets.py` remains as a historical asset-import script; it is not run
at build time or runtime.
