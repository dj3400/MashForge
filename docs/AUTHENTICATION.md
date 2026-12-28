# MashForge network authentication

MashForge 1.4 replaces the client-supplied `x-profile-id` header with real authentication for LAN and online hosting. A profile identifier is never accepted as proof of identity.

## Credentials and sessions

- **Passwords** are hashed with Node's `crypto.scrypt` using a per-password random salt. Plaintext passwords are never stored.
- **Sessions** are opaque random bearer tokens. Only a SHA-256 hash of each token is stored in `mashforge-db.json` under `authSessions`; the plaintext token is returned once at login or profile creation.
- **Expiry**: sessions last 30 days by default. Expired sessions are rejected and pruned.
- **Lockout**: repeated failed logins temporarily lock the profile.
- **Revocation**: logout revokes the current session; `DELETE /api/auth/sessions/:id` revokes one session; `POST /api/auth/sessions/revoke-others` revokes all other sessions; changing the password revokes other sessions.
- **Legacy profiles**: a profile created before 1.4.0 has no password. It can be claimed only from the host computer with `POST /api/auth/local-claim`; remote claim attempts, forwarded/tunneled requests, cross-site browser requests, and non-loopback origins are rejected. Once claimed, it has an auth record and must use password login.

## HTTP API

All protected routes require:

```http
Authorization: Bearer <sessionToken>
```

Requests without a valid token, with an expired/revoked token, or with only `x-profile-id` receive `401 Unauthorized`.

| Route | Purpose |
| --- | --- |
| `POST /api/profiles` | Create a profile. From a non-local address or forwarded/tunneled request a password of at least 8 characters is required. Returns `sessionToken` and `expiresAt`. |
| `POST /api/auth/login` | Sign in with `handle` and `password`. Returns `profile`, `sessionToken`, `expiresAt`, and session metadata. |
| `POST /api/auth/logout` | Revoke the current session. |
| `GET /api/auth/session` | Return the authenticated profile, session metadata, and whether a password is set. |
| `POST /api/auth/password` | Change the password (`currentPassword` required when one is already set). Revokes other sessions. |
| `GET /api/auth/sessions` | List the profile's sessions with device metadata and current-session marker. |
| `DELETE /api/auth/sessions/:id` | Revoke one session. |
| `POST /api/auth/sessions/revoke-others` | Revoke every session except the current one. |
| `POST /api/auth/local-claim` | Local-only claim for a legacy profile with no auth record. Rejects forwarded/tunneled requests, cross-site browser requests, and non-loopback origins. |

## WebSocket authentication

Connect with the `Sec-WebSocket-Protocol` header offering `mashforge` and the session token, for example `Sec-WebSocket-Protocol: mashforge, <sessionToken>`. The server selects `mashforge` as the subprotocol. Tokens are no longer accepted in the WebSocket URL query string, so they do not appear in proxy or access logs. An invalid token is rejected during the HTTP upgrade with `401 Unauthorized`. An unauthenticated socket may connect for public lobby updates, but `hello` returns `UNAUTHENTICATED` and every action that needs a profile (`arena:input`, `arena:leave`, `voice:join`, `voice:leave`, `voice:signal`, `voice:speaking`) is ignored until a valid token is supplied.

## Client behavior

- The web client stores the session token in local storage and sends it as `Authorization: Bearer` on API calls and in the `Sec-WebSocket-Protocol` header on WebSocket connections.
- Onboarding asks for a password when creating a profile; Settings → Account shows the current session, other sessions, password change, and sign-out controls.
- A `401` clears the stored session and returns the user to onboarding.

## Provider credentials

- **Capy** uses `CAPY_API_KEY` stored in the Capy agent's environment. Create an organization-scoped key in Capy under **Settings → API**, then add it to the Capy agent in MashForge Agent Manager (or `PATCH /api/agents/:id` with `env`). The API masks environment values as `***`; the key is redacted from errors and never written to task packages, instructions, exports, or logs. `CAPY_PROJECT_ID` is required for cloud mode and for device-mode linked workspaces, `CAPY_DEVICE_ID` selects a paired device, and `CAPY_BASE_URL` is for tests or a compatible endpoint. The acceptance key is named `MashForge 1.4.1 acceptance` and is stored in the Windows User environment variable `CAPY_API_KEY`; the real MashForge database was not modified. Device mode also requires a linked folder on the paired device for a repository in the Capy project. Changing or removing the environment resets the connection test and acceptance record; run the connection test again. Never paste the key into prompts, task packages, docs, logs, screenshots, or reports.
- **DeepAI Code** uses the signed-in DeepAI Code desktop/CLI account. MashForge does not store a DeepAI API key.
- **FreeCode** and **Freebuff** do not receive credentials from MashForge; they use their own desktop or interactive CLI sign-in. FreeCode runs copy the existing sign-in state into an isolated temporary `FREECODE_HOME` that is removed after the run; Freebuff runs use the signed-in Freebuff CLI account. Copy to Agent remains available as a fallback.
- Provider acceptance evidence must be real execution evidence. `ACCEPTED` is rejected without approval, a successful connection test, and non-mock evidence.

## Verification evidence

The 1.4.0 network authentication probe is recorded in `audits/results/1.4.0/evidence/auth-evidence.json` and `auth-probe.log`. It starts the server on `0.0.0.0`, verifies unauthenticated and profile-header-only rejection, wrong-password rejection, password login, bearer access, session listing, WebSocket token behavior, logout revocation, password change, and authenticated access over the LAN addresses. The server test suite (`server/__tests__/v14.test.ts`) covers the same behaviors in automated tests.
