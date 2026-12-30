# MashForge v1.5.4-rc - Local / Online / Two-PC Acceptance Report

Date: 2026-12-30. Tag: v1.5.4-rc (e9d5ed5). Tester: Freecode, this PC only.
Rule: local pass is never online proof. MOCK labelled.

## Headline findings
1. ONLINE FAIL (reproduced): built-in shared URL https://myspace-direct-proposal-mpeg.trycloudflare.com no longer resolves (DNS ENOTFOUND, checked twice). public-server.json on main now url:null (2026-12-30T07:00Z). Fresh 1.5.4 on another PC has no reachable shared server to upload to - consistent with brother's mod-upload failure.
2. LOCAL persistence bug (reproduced): upload commit returns 201 and writes files, DB saved on 120ms debounce (server/store.ts scheduleSave). Immediate kill loses project (orphaned files, no DB row). Windows SIGTERM does not run handler; online-host force-kills taskkill /T /F after 2s.
3. Uploads single-shot: POST /api/uploads/inspect one express.raw request (200MB), XHR progress but no chunking/resume/timeout/retry (src/lib/api.ts xhrRequest). Tunnel drop restarts at byte 0.
4. No GitHub issue describes brother's failure (issues API empty). Need exact error, file, size, format from him.

## Evidence
- typecheck PASS; test:server PASS 82/82 (MOCK); test:arena PASS 18/18; build PASS.
- Live probes: tag tunnel ENOTFOUND x2; 127.0.0.1:8787 refused; release assets present sizes match notes.
- Local live-backend scripts local-test2.mjs/local-test3.mjs: real built server over HTTP/WS.

## Matrix (detail in chat)
LOCAL: health/discovery PASS, auth PASS, uploads small/med/large PASS, rejects PASS, isolation PASS, WS PASS, restart persistence FAIL (debounce window).
ONLINE: discovery/health FAIL, everything else BLOCKED (no live server).
TWO-PC: BLOCKED (only one PC available to tester).
UI click-through, installer/portable install, real AI providers: NOT IMPLEMENTED this run.

## To unblock
1. Host: run online-host with cloudflared, leave running, share new tunnel URL.
2. Brother: exact error text, file name/size/format, app version, did onboarding load.
3. Laptop access for two-PC both-directions matrix.

## Recommended fixes (not applied)
- Stop hard-coding ephemeral trycloudflare host as fallback; show shared-server-offline state.
- Flush DB immediately on upload commit; make Windows shutdown flush; avoid taskkill /F first resort.
- Chunked resumable uploads with retry for large mods.
