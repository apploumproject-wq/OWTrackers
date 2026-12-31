# React server cutover inventory

**Date:** 2026-12-30  
**Branch:** `cloudflare-migration-foundation`  
**Purpose:** Prevent an incomplete or mixed local/server cutover.

## Current verified coupling

The main `src/App.tsx` contains approximately 171 direct `storageService.*` references across 1,055 lines and calls a wide range of local operations. It also initializes most application state synchronously from local storage. This is not a single persistence call that can safely be swapped for a remote request.

Direct local-service dependencies also exist below the root component:

| Component | Verified local dependency | Required migration |
| --- | --- | --- |
| `src/components/auth/LoginScreen.tsx` | `storageService.authenticateUser` | Replace with server session login and typed auth errors |
| `src/components/auth/InitialAdminSetupScreen.tsx` | `storageService.initializePrimaryAdmin` | Replace with one-time server setup flow; setup secret transient only |
| `src/components/management/PlanningView.tsx` | `getPlanningWeekData`, save manual row, add day row, delete manual row | Move planning reads and writes to a server-backed planning repository/API |
| `src/components/management/EmployeesTeamsView.tsx` | Generate matricule, check project assignment, read employee activities | Move ID generation and assignment/activity reads to application services; do not use client-side generation as an authority |

These are additional dependencies beyond the calls in `App.tsx`. A repository-wide component audit is required before declaring the UI free of local persistence.

## Root application responsibilities to migrate

The following groups are all currently orchestrated through `storageService` from `App.tsx`:

1. **Session and identity:** current user, local session persistence, login hydration, logout, account refresh and theme.
2. **Bootstrap/reference data:** companies, tasks, projects, teams, schedules, templates, objectives, reference times, quality criteria and admin configuration.
3. **Employee state:** shift state, activities, timer transitions, pause/outing transitions, timer-field updates, completion and pending activity synchronization.
4. **Employee requests:** outing requests, correction requests and leave requests.
5. **Management workflows:** account create/import/update/status, team management, schedule changes, outing/correction review, quality evaluation, objective and reference-time changes.
6. **Planning and permissions:** planning access, planning revisions, supervisor permissions, planning rows and leave-management scope.
7. **Derived reads:** current user's projects, manageable employees, quality-control project scope, used pause slots, live time calculations and personal leave summaries.

The list is not exhaustive of every component's internal reads. It is the root orchestration inventory from the current `App.tsx`.

## Existing server-side coverage

The current Cloudflare client/Worker pair already has typed routes for authentication, bootstrap, accounts, employee timer actions, outing/correction requests, leaves, quality review, schedules, planning mutations, planning access and supervisor permissions.

The generic shared-data mutation route supports only a deliberately bounded set of global/reference collections: companies, tasks, company-task mapping, teams, reference times, objectives, quality criteria, form templates, projects and admin configuration. It is not intended for employee-owned workflow data.

## Known gaps before safe cutover

- The main login and initial-admin screens still call the local service.
- The main application session is initialized synchronously from local storage; it needs an asynchronous server-session bootstrap and explicit loading/error states.
- The main workspace data is still loaded through synchronous local getters. The server bootstrap response needs a validated domain normalizer before it can feed existing UI types.
- The planning view and employee/team view have direct local-service calls outside the root component.
- The root component expects many synchronous results, while server operations are asynchronous. Handlers and affected UI components need explicit pending/error behavior.
- Several management operations (project/form publishing and editing, account profile mapping, reference/catalog maintenance, theme, audit and planning reads) need a verified route-to-operation mapping before their controls can be enabled in server mode.
- A route being present in the Worker is not proof that every role can safely use it; shared role/scope contract tests are required for each operation.
- There must be no silent local fallback after an authenticated server session is selected.

## Safe implementation order

1. **Freeze the contract:** use `docs/API_CONTRACT.md` as the provider-neutral HTTP contract and reconcile it against every local operation.
2. **Normalize server bootstrap:** implement and test a pure conversion from the versioned API bootstrap to the existing UI/domain model. Reject incomplete or inconsistent payloads.
3. **Move authentication:** server status, initial setup, login, current session and logout; preserve local backup data untouched.
4. **Move read paths:** load workspace data from the server, enforce loading/error states and verify role-scoped visibility.
5. **Move writes by workflow:** employee timers first, then requests, management operations, planning and configuration. Each write needs retry/idempotency and visible failure handling.
6. **Remove direct component dependencies:** planning, employee/team screens and any further discovered local-service imports must use application services only.
7. **Run end-to-end role and multi-device tests:** verify concurrent edits, session expiry, retries, exports and recovery.
8. **Only then enable a deployment profile:** choose Cloudflare/D1 or the enterprise's confirmed alternative. Keep local storage as a backup/import source until reconciliation and restore are proven.

## Safety constraints

- Do not delete or overwrite local data as part of an intermediate refactor.
- Do not enable a partially implemented server mode for users.
- Do not fall back to local writes when server writes fail.
- Do not deploy, migrate production data or create production accounts without explicit authorization.
- Do not claim provider portability until a second adapter passes the same contract suite.


## Additional verified migration infrastructure

The repository already contains a useful read-only migration/reconciliation layer. It must be reused rather than duplicated:

- `src/services/readRepository.ts` defines a small generic `ReadRepository<TSnapshot>` contract with an explicit enabled flag.
- `src/services/localDataSnapshot.ts` implements a read-only local snapshot reader covering 20 business collections, including dynamic per-user shift/activity keys. It validates malformed values as incomplete and can remap source user IDs to target IDs.
- `src/services/localAccessSnapshot.ts` separately captures supervisor permissions and explicit Planning access, including ID mapping and incomplete-data diagnostics.
- `src/services/cloudflareReadOnlyRepository.ts` retains the raw read-only transport and now also exposes an opt-in normalized Cloudflare domain snapshot. The normalized path validates all 20 expected collections, row counts and record-version references before exposing collection-keyed data. Both paths remain disabled by default and disconnected from the application workspace.
- `src/services/snapshotComparison.ts`, `accountAccessComparison.ts` and `cloudflareReconciliationService.ts` provide read-only comparison of business records, accounts and access settings. Reconciliation reads remote data with GET requests and does not write either side.

### Consequence for the next implementation step

There is already a generic *transport-level snapshot reader* contract, but not yet a shared, normalized application repository contract. The local snapshot is a migration/export representation, not the complete live UI state: it intentionally excludes account credentials and some derived/user-scoped views. The Cloudflare bootstrap has a different wire shape and must not be passed directly to existing UI state setters.

An initial transport-to-domain collection normalizer now exists in `src/domain/serverSnapshotNormalizer.ts` and is used by `createCloudflareDomainReadOnlyRepository`. It rejects missing/extra collections, count mismatches and malformed rows. This is deliberately not yet the complete React domain mapper: mapping server account/profile fields into `AppUser`, `ManagedEmployee`, shift/activity models and all derived state remains outstanding. Only after that model is covered should the application initialize from an asynchronous repository. Reusing the current migration snapshot as the live application bootstrap would be incorrect.

### Additional direct-component findings

A second source audit confirmed that the remaining local calls in `PlanningView` include a planning-week read as well as mutations, and that `EmployeesTeamsView` directly calls local matricule generation, project-assignment checks and activity reads. The login and first-admin setup components still call local authentication methods. The Cloudflare migration panel uses server authentication independently, but this is not the main app login flow.


## Server API coverage versus remaining React calls

A route-level audit of `cloudflare/worker/index.ts` and the client transport confirms the following coverage and gaps (branch audit, 2026-12-31):

### Existing server operations already represented in the client transport

- Authentication: status, setup, login, current session and logout are exposed by `cloudflareAuthService`, but only the separate migration panel uses them today.
- Bootstrap: `GET /api/data/bootstrap` is validated by `cloudflareDataService.getBootstrap()`.
- Account management: list, create, update and chunked Excel import are exposed.
- Access: supervisor permissions and Planning access have read/write methods.
- Employee workflows: shift transitions, treatment/pause/outing timers, timer updates/completion, outing requests/reviews, leaves, correction requests/reviews, quality reviews and schedule writes have typed client methods.
- Planning writes: manual-row save, day-row add, manual-row delete and Planning access write have client methods.
- Shared reference data: bounded generic mutations are available for the Worker allowlist, with operation IDs and server-side version checks.

### Remaining gaps to close before live cutover

1. **No complete application repository boundary.** `App.tsx` still reads and writes through `storageService`; the existing read-only interface returns snapshots, not the typed state/actions expected by React. It must be replaced or wrapped by an asynchronous domain repository that can have local and server adapters.
2. **Planning read contract is missing.** `PlanningView` calls `getPlanningWeekData(weekStartYmd, user)`. The bootstrap includes raw planning collections, but there is no dedicated typed client method or documented, tested adapter that derives exactly the same week rows, totals, visibility and manual entries. Do not assume a raw bootstrap array is equivalent.
3. **Employee-management derived reads are still local.** `EmployeesTeamsView` calls `generateNextMatricule`, `isEmployeeAssignedToProject` and `getActivitiesForUser`. Activities exist in bootstrap, but matricule generation and project-assignment semantics need a shared pure domain implementation (and server uniqueness validation remains authoritative). Activity filtering must respect the authenticated actor's allowed scope.
4. **Authentication cutover is not integrated.** The login and initial-admin setup screens now call the `authService` application boundary, whose active adapter still delegates to local storage. The Cloudflare HttpOnly-cookie client remains separate and is not activated for the main application. A server adapter still needs profile mapping, transient one-time setup-secret collection, session restoration, expiry handling and integration with the complete workspace bootstrap; no local credential fallback is acceptable in server mode.
5. **Bootstrap-to-domain mapping is not complete.** Worker bootstrap data uses snake_case collection keys and server account objects; React uses domain types such as `AppUser`, `ManagedEmployee`, `EmployeeShiftState`, `ActivityRecord`, and `PlanningWeekData`. A single validated mapper must explicitly handle optional fields, nullability, dates, role-limited collections and derived display fields.
6. **Writes must be audited beyond the currently typed client methods.** Every remaining `storageService` mutation in App and child components needs a server operation or a bounded generic mutation with an explicit collection allowlist, optimistic-concurrency behavior and role checks. Generic mutations must not be used for sensitive workflow transitions or account records.
7. **Local-only preferences and session state need a decision.** Theme preferences may remain device-local by design, but authentication/session state must move to the secure HttpOnly server cookie. The app must not treat a local user ID as an authenticated session.

### Safe implementation order

1. Extract pure, testable domain mappers and derived functions (bootstrap mapping, Planning week derivation, matricule candidate formatting, project assignment checks) without changing runtime behavior.
2. Add contract tests for each mapper and compare derived results against the existing `storageService` behavior using representative fixtures.
3. Define an asynchronous application repository contract for auth, bootstrap/read models and workflow commands; keep local adapter behavior unchanged initially.
4. Implement the server adapter against existing endpoints, adding only missing endpoints after their access-control and concurrency requirements are specified.
5. Migrate one vertical workflow at a time, beginning with authentication/bootstrap only after the full read model is validated; never allow mixed local/server writes in one active mode.
6. Add multi-user, role-scope, session expiry, retry/idempotency, conflict and cross-device tests before enabling server mode.

No endpoint or application runtime was changed by this audit. No deployment or production data was touched.


## Implemented pure domain extraction (2026-12-31)

- `src/domain/employeeHelpers.ts` now owns matricule candidate generation and employee/project assignment rules; `storageService.ts` reuses the same functions. Server-side matricule uniqueness remains authoritative.
- `src/domain/planningHelpers.ts` now builds the five-day Planning display model from manual rows and stored day counts. `storageService.getPlanningWeekData()` delegates to it after preserving its existing access check and fallback-date behavior. `PlanningView` now calls `planningService` rather than `storageService` directly; the service currently uses an injected local adapter and is ready for a separately tested server adapter.
- `src/domain/serverSnapshotNormalizer.ts` validates a server collection envelope and copies it into the shared collection-keyed snapshot shape.
- `createCloudflareDomainReadOnlyRepository()` wraps the Cloudflare read-only source and uses that normalizer. Bootstrap record-version metadata is now exposed and validated against returned record IDs.
- Tests cover these pure helpers, the Planning and employee-management application-service boundaries, normalized bootstrap completeness, count consistency, version metadata and the previous local behavior. The app still runs on local storage; no cutover or deployment has occurred.


## Authentication application boundary (2026-12-31)

- Added `src/services/authService.ts` with an injectable authentication adapter for login, first-admin setup, session reads/writes and initial-setup detection.
- `LoginScreen`, `InitialAdminSetupScreen` and the corresponding authentication/session entry points in `App.tsx` now depend on this service rather than calling those authentication methods on `storageService` directly.
- The active adapter deliberately remains localStorage, preserving current behavior. The Cloudflare HttpOnly-cookie client has **not** been wired into the main application: doing so before the domain bootstrap, user-profile mapping and all required workspace reads are ready would create a mixed-auth/mixed-data state.
- Added adapter-delegation tests and included them in the migration CI workflow.

This is an application boundary extraction, not an authentication cutover. The rest of the app still relies on localStorage for business data and authorization-derived state. No deployment or production data was touched.


## Employee workflow application boundary (2026-12-31)

- Added `src/services/employeeWorkflowService.ts` as an injectable command boundary for employee status transitions, treatment/pause/outing sessions, active timer updates, timer completion, outing and correction requests, and pending activity synchronization.
- The employee action handlers in `App.tsx` now call this service rather than invoking these nine storage methods directly.
- The active adapter remains `storageService`, so existing local validation and behavior remain unchanged. This is not a server cutover; a future server adapter must preserve the existing command semantics, enforce actor scope on the Worker, and handle idempotency/conflicts before activation.
- Added delegation tests and included them in the migration CI workflow.

The latest migration branch now has separate application boundaries for authentication, Planning, employee management derived reads, and employee workflow commands. Other management mutations and the complete application bootstrap remain to be extracted and validated.


## Audit-log read boundary (2026-12-31)

- Added `src/services/auditService.ts` with an injectable `getLogs()` read method.
- All audit-log reads from `App.tsx` now go through this service rather than directly through `storageService.getAuditLogs()`.
- The local adapter preserves the existing audit record shape. A future server adapter must apply actor/role scoping and map the server audit representation before use.
- Added a delegation test and included it in CI.

This is only a read-boundary extraction; audit writes and the rest of management workflows remain to be migrated.


## Leave-management application boundary (2026-12-31)

- Added `src/services/leaveService.ts` as an injectable boundary for leave authorization checks, manager-scoped leave reads, employee leave reads, manageable-employee lists, and create/update/status commands.
- `App.tsx` now delegates all direct leave-related storage calls to this service, including initial hydration, refreshes, management actions and view props.
- The local adapter remains active, preserving existing validation, supervisor team scope, sorting and audit behavior. This is not a server cutover; server mode must enforce the same scope on the Worker and handle concurrent updates before activation.
- Added adapter-delegation tests and included them in migration CI.



## Quality-control application boundary (2026-12-31)

- Added `src/services/qualityControlService.ts` for actor-scoped quality-control reads, authorized project lists, and evaluation commands.
- `App.tsx` delegates quality-control reads and evaluation operations to the service, including hydration, post-treatment refresh, management actions and view props.
- The existing local adapter remains active. Its employee/self scope, manager access, supervisor project scope, evaluation checks, audit logging and linked activity updates are preserved.
- Added adapter-delegation tests to migration CI. Server cutover remains blocked until Worker-side authorization and linked activity updates match these semantics.


## Outing authorization application boundary (2026-12-31)

- Added `src/services/outingService.ts` for outing-request reads and manager review decisions.
- `App.tsx` now uses this boundary for initial state, refreshes, and review actions.
- Request creation remains in the existing employee workflow service; the local storage adapter and audit trail remain unchanged.
- Added delegation tests to migration CI. Server cutover still requires equivalent role authorization and audit behavior.


## Project-management application boundary (2026-12-31)

- Added `src/services/projectManagementService.ts` for project reads, project creation and editing, company/task associations, employee/team assignments, published project-form versions, and form-template management.
- `App.tsx` now delegates these project and form operations through the application service instead of calling the local storage service directly.
- The injected adapter remains the existing local storage implementation, preserving current authorization checks, validation, audit logging and return values. This is an extraction only; no server cutover or data movement occurred.
- Added adapter-delegation coverage to migration CI. A future server adapter must preserve project visibility and manager authorization, assignment semantics, form version history, concurrency and audit behavior.


## Correction-request application boundary (2026-12-31)

- Added `src/services/correctionRequestService.ts` for correction-request reads and manager review decisions.
- `App.tsx` now delegates those operations through the service. Request creation remains part of the employee workflow command boundary.
- The local adapter remains active, preserving existing review validation, authorization and audit behavior. Added delegation tests to migration CI; server-side scope and audit parity remain required before cutover.


## Schedule application boundary (2026-12-31)

- Added `src/services/scheduleService.ts` for schedule reads and manager schedule updates.
- `App.tsx` delegates schedule retrieval and save operations through this boundary.
- The local adapter remains active. The existing actor is passed through unchanged so account schedule synchronization and audit logging remain intact; tests cover delegation and actor forwarding.
- A future server adapter must preserve schedule/account consistency, manager permissions, and audit semantics before cutover.
