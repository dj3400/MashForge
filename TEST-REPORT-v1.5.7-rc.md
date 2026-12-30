# MashForge v1.5.7-rc - Local / Online / Two-PC Acceptance Report

Date: 2026-12-30. Version: 1.5.7 (package.json). Tester: Freecode, this PC only.
Rule: local pass is never online proof. MOCK labelled. Do not report ONLINE PASS unless traffic traversed a real public relay.

## What changed in 1.5.7
- New Epic Games Launcher (eglv2) detection: scans `%LOCALAPPDATA%\com.epicgames.eglv2\installations.jsonl` + manifest summaries; legacy `.item` unchanged. Real-PC proof: this PC's Fortnite found (169,249,769,933 bytes) via LOCAL live backend.
- Flicker fix: removed `setLoading(true)` from refresh paths in 12 frontend files; GameLibrary post-action refreshes are silent.
- Online host hardening: publish only after public health passes; kill/restart tunnel if unpublished after 180s; never replace a verified URL with an unverified one; passes `MASHFORGE_HOST_TOKEN` to server; Electron remote probe deadline 180s.

## LOCAL (real built server, production env, this PC)
PASS: typecheck, build (web 2305 modules, server 927.2kb), test:server 92/92 (incl. v157 eglv2 tests), test:arena 18/18, test:audits 23/23, test:e2e 66/66.
PASS (live backend scripts local-qa*.mjs): health v1.5.7, static UI, create/login/wrong-password-401, /api/me + settings PATCH, library list, Epic scan (real Fortnite), Steam scan, full rescan detected=20, launchers steam:19 epic:1, project create/read/write/validate/build/export zip 5717 bytes/verify, upload inspect 201 + commit 201, mod catalog + history, agents/roles, /api/catalog, /api/my-mashups, network/lobbies, WebSocket subprotocol, unauthenticated /api/me 401, host-shutdown no-token 403 / with-token 200 / exits.

## ONLINE
FAIL/BLOCKED by relay availability, not by app code (all app assertions were ready to run through a public URL):
- cloudflared quick tunnels: 9 of 10 attempts registered at edge but hostname never published in Cloudflare DNS (NXDOMAIN via DoH, multiple hostnames, waits up to 10 min). The one success later also NXDOMAIN. Mechanism confirmed: this is the brother's dead-server experience.
- bore (bore.pub:7835): connection actively refused from this PC (website 200).
- ngrok v3.39.17: installed, but ERR_NGROK_4018 - requires account authtoken (user declined account steps).
- localhost.run SSH relay: connects + banner, never issues tunnel URL from this PC.
- serveo.net: SSH exit 255, no URL.
- GitHub SSH relay (ssh.github.com:443): network reachable, requires user-added SSH key (user declined).
No ONLINE PASS is claimed. When a relay publishes, run: profile create, library games/launchers, Epic scan expected LOCAL_ONLY 403, project create, upload inspect+commit, WebSocket, shutdown guards.

## TWO-PC
BLOCKED: only one PC available to agent; brother/laptop not provided. Brother's exact failure text/file/size/version still unknown.

## NOT IMPLEMENTED / UNVERIFIED
- Real Epic launch (protocol URI artifactId Fortnite) unverified against live Epic; direct-exe path verified to exist.
- Flicker fix not visually verified in Electron UI (portable 1.5.6 still predates it).
- No persistent live host: public-server.json url:null until online-host runs with a publishing tunnel.

## To unblock online (no steps taken for user)
1. A relay that publishes from this network (named cloudflared tunnel / ngrok authtoken / added SSH key), OR
2. Run `npm run online:host` on a machine/network where quick-tunnel DNS publishes, leave it running.
3. Brother: exact error text, file name/size/format, app version.
