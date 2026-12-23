# Cloudflare foundation

This directory contains the first isolated Cloudflare deployment foundation.

- `worker/index.ts`: health/readiness endpoints plus the first server-side authentication and session API.
- `schema/0001_initial.sql`: D1 baseline for server-side identities, sessions and a loss-minimizing JSON record store.
- `wrangler.toml.example`: configuration template. Do not commit real account IDs, tokens or secrets.

## Local preparation

1. Install dependencies from the repository root.
2. Copy this example to `cloudflare/wrangler.toml` only after creating the dedicated OWTrackers D1 database.
3. Replace the D1 database ID locally; never commit credentials or API tokens.
4. Apply the schema to a test database before any production database.
5. Verify `/api/health` and `/api/ready` before adding authenticated routes.

This foundation is not yet a production application API. Business-data routes, authentication, session cookies, authorization checks, import/export and rate limiting must be implemented and tested before connecting the React frontend.

## Authentication API foundation

The Worker currently exposes these server-side routes:

- `GET /api/auth/status` — indicates whether the primary administrator has been initialized.
- `POST /api/auth/setup` — creates the one and only primary administrator.
- `POST /api/auth/login` — accepts `{ "identifier", "password" }`; username, matricule or email are supported.
- `GET /api/auth/me` — returns the authenticated user's public profile.
- `POST /api/auth/logout` — revokes the current session.

### Required first-admin protection

Before deploying the Worker, generate a long random setup secret and store it as a Worker secret named `SETUP_SECRET` (never as a plain variable, frontend setting or GitHub file). The first-admin endpoint requires the `x-owtrackers-setup-key` header to match this secret. Do not expose this secret in React code or commit it. The UI integration must collect it only for the one-time initial setup and send it directly to the API. The secret must not be stored in localStorage, sessionStorage, browser cookies, or the user's profile.

For example, generate a secret locally with a password manager or a cryptographically secure generator, then set it with Wrangler from the `cloudflare` directory:
```sh
npx wrangler secret put SETUP_SECRET
```

### Security model

- New passwords use PBKDF2-HMAC-SHA-256 on the Worker; password hashes are never sent to the browser. The Worker can verify the existing local SHA-256-salted format during a controlled account import and immediately replace it with PBKDF2 after a successful login.
- Sessions use random opaque tokens; only SHA-256 token digests are stored in D1.
- Session cookies are HttpOnly, Secure, SameSite=Lax, Path=/ and have a bounded lifetime.
- Login failures are throttled by a hashed identifier/IP key.
- The setup route requires the one-time secret and the D1 unique constraint also prevents a second primary administrator.
- Mutating requests require the expected Origin. Configure `APP_ORIGIN` to the exact production origin when deploying.
- Route the API through the same site origin (for example a Pages Function/service binding or a Worker route on the app hostname). Do not rely on third-party cookies across unrelated hostnames.

**Important:** these routes are a backend foundation, not yet wired to the React login screens. The rest of the app still reads and writes business data through localStorage. Do not deploy this as a completed multi-user production app or create live user accounts until the remaining API authorization and data migration phases are complete.
