# Cloudflare foundation

This directory contains the first isolated Cloudflare deployment foundation.

- `worker/index.ts`: minimal API with health and D1 readiness endpoints only.
- `schema/0001_initial.sql`: D1 baseline for server-side identities, sessions and a loss-minimizing JSON record store.
- `wrangler.toml.example`: configuration template. Do not commit real account IDs, tokens or secrets.

## Local preparation

1. Install dependencies from the repository root.
2. Copy this example to `cloudflare/wrangler.toml` only after creating the dedicated OWTrackers D1 database.
3. Replace the D1 database ID locally; never commit credentials or API tokens.
4. Apply the schema to a test database before any production database.
5. Verify `/api/health` and `/api/ready` before adding authenticated routes.

This foundation is not yet a production application API. Business-data routes, authentication, session cookies, authorization checks, import/export and rate limiting must be implemented and tested before connecting the React frontend.
