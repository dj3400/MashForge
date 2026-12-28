# MashForge media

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
