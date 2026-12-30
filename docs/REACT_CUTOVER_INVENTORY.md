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
