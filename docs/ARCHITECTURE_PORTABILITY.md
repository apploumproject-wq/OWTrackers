# Architecture decision: provider-neutral deployment and persistence

**Status:** Accepted as the target architecture; implementation is incremental.  
**Date:** 2026-12-30  
**Scope:** OWTrackers application, API, persistence and deployment.

## Context

OWTrackers currently has two distinct paths:

- The main React application still reads and writes business data through the browser `localStorage` service.
- The migration foundation adds a Cloudflare Worker API and a D1 schema, but the main application has not completed its API cutover.

The eventual enterprise hosting environment is not known. It would therefore be premature to make Cloudflare, D1, PostgreSQL, a particular cloud vendor, or a specific hosting product a permanent application requirement.

## Decision

Keep the OWTrackers business rules and browser-facing application independent of the hosting provider and database engine. Treat Cloudflare Workers/D1 as one deployment adapter, not as the definition of the product architecture.

The target boundaries are:

1. **Presentation:** React screens and UI state. Screens must not depend on a database SDK, SQL dialect, Cloudflare binding, or provider-specific environment variable.
2. **Application services:** typed use cases for authentication, bootstrap/read, employee workflows, management workflows, and administration. They expose domain-level operations and errors.
3. **Repository contracts:** interfaces for the persistent data operations required by those use cases. Contracts describe OWTrackers entities and transactions, not SQL statements or vendor SDK types.
4. **Infrastructure adapters:** implementations of those contracts for a selected deployment. The existing Cloudflare Worker/D1 implementation is one adapter. A conventional server/database adapter (for example PostgreSQL) may be added when an actual hosting target is selected.
5. **Deployment configuration:** environment-specific origins, secrets, database connections, migrations and runtime bindings are supplied outside the React bundle. No production secret or database credential belongs in Vite client variables.

## Provider and database portability rules

- Do not import Cloudflare Workers, D1, Wrangler or Pages types into shared domain/application modules.
- Do not expose SQL, D1 statement objects, provider-specific IDs or database connection details to React components.
- Keep authorization and data-scope enforcement on the trusted server for every adapter. Hiding UI controls is not authorization.
- Preserve the same role model and permission semantics across deployments; test the same authorization contract against each adapter.
- Use parameterized queries and explicit transaction boundaries in each adapter.
- Define migrations per database engine where necessary, while keeping the logical schema and migration intent aligned.
- Use portable identifiers, timestamps and serialization rules. Do not depend on database-generated behavior unless the repository contract specifies it.
- Keep session cookies same-origin where possible. If a deployment requires a different topology, document and test its CSRF, cookie and origin protections rather than weakening them.
- Keep import/export and backup formats provider-neutral so a customer can move data without depending on a vendor-specific backup format.

## Target deployment profiles

These are options, not commitments or current supported production targets:

| Profile | API runtime | Database | Status |
| --- | --- | --- | --- |
| Current migration target | Cloudflare Worker | Cloudflare D1 | Foundation implemented; React cutover and remote validation outstanding |
| Enterprise-managed server | Node.js or another supported server runtime | PostgreSQL or another selected relational database | Future adapter; requires a confirmed target |
| Existing enterprise cloud | Runtime selected by the enterprise | Managed relational database selected by the enterprise | Future deployment profile |

The application should not select a provider automatically. The deployment profile is chosen by the operator and documented with its required environment variables, secrets, migration command and backup procedure.

## Incremental implementation plan

### Phase A — preserve and formalize boundaries

- Keep the current localStorage implementation working while the React cutover is developed.
- Document the application-facing data/authentication contracts and identify every localStorage-dependent workflow.
- Ensure the Cloudflare implementation is called through application services rather than directly from screen components.
- Keep provider-specific deployment files under their infrastructure/deployment directories.

### Phase B — connect the main application to server services

- Introduce an explicit runtime configuration that selects local development or a configured server API.
- Route login, current-session checks, logout and initial-admin setup through the server authentication service.
- Route bootstrap reads and each business write through typed application operations.
- Preserve local export/backup and reconciliation until the server-side migration has been verified.
- Never silently fall back to localStorage after a server authentication or write failure; that could create split-brain data and misleading success messages.

### Phase C — prove the first server adapter

- Complete the Cloudflare/D1 React cutover only behind an explicit deployment configuration.
- Test all roles, permissions, multi-user concurrency, session expiry, retries and idempotency against the API.
- Validate migrations, backups, restore and rollback against a non-production database.
- Do not call the migration complete until the existing workflows are covered end to end.

### Phase D — add an enterprise adapter only after its target is known

- Select the runtime and database from the enterprise's actual constraints.
- Implement the same repository and application-service contracts for that target.
- Run the shared contract and authorization suites against both adapters.
- Verify import/export compatibility and a tested restore path before moving enterprise data.

## Acceptance criteria

The architecture is considered provider-portable when:

- React components contain no provider-specific persistence logic.
- The application service contracts are independent of Cloudflare and any specific SQL engine.
- At least one server adapter implements the full required contract and passes shared tests.
- A second adapter can be added without changing business rules or screen components.
- Role checks, data scoping, audit behavior, concurrency handling and idempotency are verified consistently.
- Deployment configuration and secrets can be changed without rebuilding business logic or exposing secrets to the browser.
- Data can be exported, backed up and restored without relying on a single provider's proprietary format.

## Explicit non-goals

- Do not build speculative adapters for every database or cloud vendor before an enterprise target is identified.
- Do not remove localStorage before the server-backed application path and recovery procedure are proven.
- Do not provision, deploy, migrate or modify production infrastructure as part of this architecture decision.
- Do not merge the migration pull request solely because this document exists.

## Current implementation status

This document records the target and constraints; it does not claim that the React cutover or a second database adapter already exists. The Cloudflare Worker/D1 foundation remains provider-specific infrastructure until the application-service and repository boundaries are implemented and verified.
