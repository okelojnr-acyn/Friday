# Plan: sessions that last weeks and can't be stolen by a script

Step 5 of the auth review (2026-12-16). Steps 1-4 are PRs #247-#250
(Friday) and #277-#279 (Friday Host).

## Where we are

- A sign-in gives a 24-hour JWT (HS256, `JWT_SECRET`). The web keeps it in
  `localStorage` (`friday.session`; the till has `friday.pos.session`) and
  sends it as `Authorization: Bearer` from 13 files.
- Each sign-in has a row in `core.sessions`. The middleware refuses a
  token whose `sid` was signed out (the Devices page).
- `POST /auth/refresh` swaps a token that hasn't expired yet for a new one.
  Since this PR the web calls it once a token is past half its life
  (`keepSessionFresh`), so a daily user stays signed in. Someone away for
  more than 24 hours signs in again, which a working passkey makes one tap.
- Till PIN tokens (`via=pos`, 12 h) and Guss tokens (`via=guss`) can't be
  refreshed. That stays.

What's still wrong: any script that runs on the page (an XSS, a
compromised npm package) can read the token from `localStorage` and use
it from anywhere for up to 24 hours, and refreshing could keep it alive
for as long as its session isn't signed out.

## Where we want to be

- A **refresh cookie** on the kernel's origin: `HttpOnly; Secure;
  SameSite=Lax; Path=/auth`. It holds a random 256-bit value; the kernel
  stores only its SHA-256 in `core.sessions`. A script can't read it.
- A **short access token** (the same JWT, 15 minutes), kept in memory only.
  On load and on a 401, the web calls `POST /auth/refresh` with
  `credentials: "include"` and gets a new one.
- The refresh value **rotates** on every use. If an old value comes back
  after its 30-second grace period (two tabs at once), the whole session
  is revoked: someone copied it.
- Lifetime: 30 days since last use, at most 90 days after sign-in. Signing
  out, or removing the device on the Devices page, ends it at once.

The kernel is on `*.tenants.fridayhost.dev` and the web on
`friday.fridayhost.dev`. That's one site, so the cookie is first-party and
Safari's tracking protection leaves it alone. Self-hosted Friday serves
both from one origin (`/kernel`).

## Pieces

1. **K1 (kernel):** migration adding `refresh_hash`, `refresh_prev_hash`,
   `rotated_at` and `expires_at` to `core.sessions`. `IssueFor` sets the
   cookie (`friday_rt`, or `friday_pos_rt` when the request says
   `X-Friday-App: pos`, so a cashier's sign-in never replaces the owner's,
   as `session.ts` already guarantees for storage). `/auth/refresh`
   accepts the cookie or, as now, a Bearer token. Every response to the
   web's origin keeps `Access-Control-Allow-Credentials: true` with the
   exact `CORS_ORIGIN`.
   - CSRF: `/auth/refresh` and `/auth/sessions/sign-out` need the
     `X-Friday-App` header (which forces a CORS preflight) and an `Origin`
     equal to `CORS_ORIGIN`. SameSite=Lax already stops cross-site POSTs.
   - The response says `{"cookie": true}` so the web knows this kernel
     can do it.
2. **W1 (web):** `session.ts` keeps the access token in memory (and
   org/role/email in `localStorage`, which aren't secrets). On load: try
   the cookie refresh; with an old `localStorage` token, call refresh once
   with it (the kernel answers with a cookie), then delete the token. If
   the kernel doesn't answer `cookie: true`, keep today's behaviour. One
   `BroadcastChannel("friday-auth")` shares the new access token between
   tabs, so they don't all refresh at once.
   - The 13 `Bearer` call sites go through one `authHeader()` helper.
   - PIN sign-ins on the till stay as they are (12 h, no cookie).
3. **K2 (kernel):** a Friday Host SSO exchange (`/auth/sso`) and an invite
   or code sign-in also set the cookie (they all go through `IssueFor`).
4. **Clean-up:** once every install has K1 (Friday Host shows versions),
   drop the `localStorage` token path and the Bearer refresh.

## Order and deploy

K1 goes first and changes nothing for today's web. W1 merges next (live
on Vercel) and falls back on kernels without K1. The owner clicks Update
for K1 at any point; nobody is signed out by any step.

## Tests

- Kernel (DB): cookie set at sign-in; refresh rotates; the previous value
  works within 30 s and revokes the session after; sign-out and Devices
  removal end the refresh; 30-day idle and 90-day absolute expiry; the
  POS cookie is separate; CSRF header and Origin checks.
- Web: memory token; migrating an old `localStorage` token; falling back
  on an old kernel; two tabs refreshing once; a 401 refreshing and
  retrying once.
- Chrome by hand: sign in, close the browser, come back the next day
  still signed in; sign the device out from another device and confirm
  the first one is signed out on its next call.

## Not in this plan

- Moving Friday Host's session (already an HttpOnly cookie on
  fridayhost.dev).
- DPoP or device-bound session credentials (Chrome DBSC). Revisit when
  Safari and Firefox support them.
