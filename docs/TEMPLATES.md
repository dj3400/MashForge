# MashForge 1.3 — mod creation templates

MashForge 1.3 exposes explicit templates per adapter instead of pretending every game supports the same kind of authoring. Each template declares its creation level, scaffolded files, build requirements, install method, validation, limitations, and required tools. The same metadata is returned by `GET /api/adapters` and shown in the Create flow and Game Workspace.

## Creation levels

| Level | Meaning |
| --- | --- |
| `native` | MashForge creates a real, loadable file format for the game or loader and can validate, build, and install it without an external compiler. In-game behavior still requires manual testing. |
| `scaffold` | MashForge creates real source/config files and packages them, but the game's own compiler/loader or an external toolchain is required for the final artifact or in-game behavior. |
| `source-project` | MashForge creates a source project and packages it as a source zip; it does not generate the game's binary container (for example a BG3 `.pak`). |
| `import-only` | MashForge manages existing mod files but does not author new content for the game. |

## Templates

| Adapter | Template id | Level | What MashForge creates | Build | Install | Honest limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `minecraft-resourcepack` | `minecraft-resource-pack` (default) | native | `pack.mcmeta`, `assets/minecraft/lang/en_us.json`, generated `pack.png` and item texture | Deterministic zip of `package/` | `.minecraft/resourcepacks/<slug>` with backup/restore and enable/disable | Real Minecraft launch/in-game behavior is not verified on this PC; tests use a temporary `.minecraft` and fake launcher. |
| `minecraft-resourcepack` | `minecraft-data-pack` | native | `pack.mcmeta` (`pack_format` 48), `data/minecraft/tags/function/load.json`, `data/<namespace>/function/load.mcfunction`, `hello.mcfunction` | Deterministic, reproducible zip | World `datapacks/<slug>` (single world under `saves/`, or configured `modsDir`) with disable/enable/uninstall | Requires a world; in-game behavior requires `/reload` or world reload and manual verification. |
| `stardew-smapi` | `stardew-smapi-mod` (default) | scaffold | `manifest.json`, `MashForgeMod.csproj`, `ModEntry.cs` | `dotnet build` against SMAPI assemblies | `Mods/<slug>` with backup/restore | Requires .NET SDK and SMAPI; build is blocked with an explicit reason when `dotnet` or SMAPI is absent. |
| `stardew-smapi` | `stardew-content-patcher` | native | `manifest.json` (`ContentPackFor: Pathoschild.ContentPatcher`), `content.json` (`EditData` example), README | Deterministic zip; no `dotnet` required | `Mods/<slug>` with backup/restore | Requires Content Patcher in-game; in-game behavior is not verified automatically. |
| `bethesda-data` | `bethesda-loose-files` (default) | scaffold | Loose files under `package/Data/`, README | Deterministic zip | Overlay into `Data/` with per-file backup/restore and `plugins.txt` management | Does not author binary ESP/ESM/ESL plugins. |
| `bethesda-data` | `bethesda-plugin-data` | scaffold | `plugin/plugin.json` record plan, `package/Data/SKSE/Plugins/<slug>.ini`, README | Deterministic zip | Overlay into `Data/` with backup/restore | Does not generate binary ESP/ESM/ESL plugins; the record plan is documentation for a plugin authoring tool. |
| `witcher3-mods` | `witcher3-folder-mod` (default) | scaffold | `package/content/...`, `package/bin/...`, README | Deterministic zip | `Mods/mod<slug>` with backup/restore and `mods.settings` | Does not author REDkit assets or compile WitcherScript. |
| `witcher3-mods` | `witcher3-script-mod` | scaffold | `package/content/scripts/local/mashforge_<slug>.ws` scaffold plus config/README | Deterministic zip | `Mods/mod<slug>` with `mods.settings` | WitcherScript is not compiled or validated by MashForge; test in-game. |
| `cyberpunk2077` | `cyberpunk-root-mod` (default) | scaffold | Root-relative README/config placeholders under `package/` | Deterministic zip | Overlay into game root with per-file backup/restore | Does not generate `.archive` or REDmod assets. |
| `cyberpunk2077` | `cyberpunk-cet-lua` | native | `package/bin/x64/plugins/cyber_engine_tweaks/mods/<slug>/init.lua` with `registerForEvent` handlers | Deterministic zip | Overlay into game root with per-file backup/restore | Requires Cyber Engine Tweaks; CET Lua is not executed by MashForge. |
| `cyberpunk2077` | `cyberpunk-redscript` | scaffold | `package/r6/scripts/<slug>/<slug>.reds` module scaffold | Deterministic zip | Overlay into game root with per-file backup/restore | redscript is not compiled by MashForge; requires redscript in-game. |
| `bg3-pak` | `bg3-source-mod` | source-project | `package/info.json`, `package/meta.lsx`, `package/Mods/<slug>/meta.lsx`, `package/Public/<slug>/README.txt` | Source zip; explicitly not a `.pak` | Requires a `.pak` in `package/`; installs `.pak` into `Mods/` and updates `modsettings.lsx` | MashForge does not write LSPK `.pak` files; pack the source with LSLib/divine first. |
| `bepinex-plugins` | `bepinex-plugin` (default) | scaffold | `package/BepInEx/plugins/<slug>/README.txt` and config scaffold | Deterministic zip | `BepInEx/plugins/<slug>` with backup/restore | Does not compile C# plugins; requires BepInEx and a plugin DLL. |
| `bepinex-plugins` | `bepinex-config-pack` | native | `package/BepInEx/config/<slug>.cfg` | Deterministic zip | `BepInEx/plugins/<slug>` with backup/restore | Config pack only; requires BepInEx and the target plugin. |
| `gmod-addon` | `gmod-lua-addon` | native | `addon.json`, `lua/autorun/<slug>_client.lua`, `lua/autorun/<slug>_server.lua` | Deterministic zip | `garrysmod/addons/<slug>` with backup/restore | Lua is not executed by MashForge; in-game behavior is not verified automatically. |
| `generic-overlay` | — | import-only | No creation template | — | Imported archives installed into a chosen folder | No native authoring; requires a real game install path and a folder the game loads. |

## Build and reproducibility

- File-based builds use a deterministic zip writer: sorted entries and fixed 1980-01-01 timestamps, so repeated builds of unchanged files produce the same SHA-256.
- `mashforge.mod.json` records `buildConfig.reproducible`; release artifacts record `sha256`, `sizeBytes`, `kind`, and `reproducible`.
- Stardew SMAPI builds use `dotnet build` and are not byte-for-byte reproducible across toolchains.
- BG3 source builds produce a source zip and report clearly that it is not a `.pak`.

## Validation and verification

Every template has adapter validation rules (for example JSON validity, required `pack.mcmeta`, `.ws` presence, `registerForEvent` in CET Lua, `.reds` presence, BG3 source metadata). Validation is separate from verification: see [VERIFICATION.md](VERIFICATION.md) for the stage-by-stage workflow and honest status reporting.
