# OWTrackers HTTP API contract

**Status:** Contract inventory for the incremental server cutover.  
**Date:** 2026-12-30  
**Current implementation:** Cloudflare Worker under `cloudflare/worker/index.ts`.  
**Portability rule:** This document describes the HTTP behavior expected by the React application. It does not make Cloudflare or D1 part of the contract.

## 1. Contract principles

- The browser communicates with a same-origin `/api` endpoint. The API runtime and database are deployment choices.
- The server is authoritative for authentication, account status, roles, permissions, data scope, validation, audit, and concurrency.
- Session credentials are held in secure HttpOnly cookies; browser code must not read or persist session tokens.
- Mutating requests must enforce same-origin/CSRF protection, validate JSON and authorization, and return stable machine-readable error codes.
- Retriable mutations must accept an operation identifier and provide idempotent replay behavior.
- The API must never report success if the underlying write failed.
- A server/API failure must not silently fall back to localStorage. Such a fallback would split the source of truth.
- Provider-specific database and runtime details remain behind the server implementation.

## 2. Authentication and session

| Method | Path | Purpose | Current Worker route |
| --- | --- | --- | --- |
| GET | `/api/auth/status` | Check whether initial admin setup is complete | Yes |
| POST | `/api/auth/setup` | Create the single primary administrator | Yes |
| POST | `/api/auth/login` | Authenticate username, matricule or email | Yes |
| GET | `/api/auth/me` | Resolve current authenticated account | Yes |
| POST | `/api/auth/logout` | Revoke current session | Yes |

Security requirements:

- Initial setup requires a one-time server-side secret. It must never be embedded in the frontend bundle or persisted in browser storage.
- Password hashes remain server-side. Legacy password hashes may only be upgraded after successful authentication.
- Disabled and archived accounts cannot establish a session.
- Session expiry and revocation must be enforced server-side.
- Login throttling and identifier collision handling must not disclose whether an account exists.

## 3. Bootstrap and shared data

| Method | Path | Purpose | Current Worker route |
| --- | --- | --- | --- |
| GET | `/api/data/bootstrap` | Return role-scoped initial application data | Yes |
| POST | `/api/data/mutations` | Batch guarded create/update/delete for approved shared collections | Yes |

The bootstrap response currently contains a schema version, actor, effective permissions, planning access, visible users, scoped data collections and collection counts. A backend must not trust client-supplied collection names or client-side filtering.

Generic mutations are not a universal write escape hatch. They are limited to approved shared/reference collections; user-owned and workflow records use typed routes below.

## 4. Employee and workflow operations

| Method | Path | Purpose | Current Worker route |
| --- | --- | --- | --- |
| POST | `/api/shift/transition` | Change presence state | Yes |
| POST | `/api/shift/start-treatment` | Start a treatment session | Yes |
| POST | `/api/shift/start-pause` | Start an allowed pause | Yes |
| POST | `/api/shift/start-outing` | Start an outing | Yes |
| POST | `/api/shift/update-active` | Update active timer fields | Yes |
| POST | `/api/shift/complete` | Complete active timer and save activity | Yes |
| POST | `/api/outing-requests` | Create an outing authorization request | Yes |
| POST | `/api/outing-requests/review` | Approve or reject an outing request | Yes |
| POST | `/api/leaves` | Create a leave record | Yes |
| POST | `/api/leaves/update` | Update a leave record | Yes |
| POST | `/api/quality-controls/review` | Review a quality-control record | Yes |
| POST | `/api/correction-requests` | Create an activity correction request | Yes |
| POST | `/api/correction-requests/review` | Review a correction request | Yes |

Each route must validate the authenticated actor, role, effective permission, target record ownership/scope, state transition and relevant business constraints. State-changing requests must be idempotent using an operation identifier.

## 5. Management, planning and account operations

| Method | Path | Purpose | Current Worker route |
| --- | --- | --- | --- |
| GET/POST | `/api/users` | List/create managed accounts | Yes |
| POST | `/api/users/update` | Update account/profile/status/password | Yes |
| POST | `/api/users/import` | Import accounts in resumable chunks | Yes |
| POST | `/api/schedules/save` | Save employee schedule | Yes |
| POST | `/api/planning/manual-row` | Save a manual planning row | Yes |
| POST | `/api/planning/day-row/add` | Add a planning day row | Yes |
| POST | `/api/planning/manual-row/delete` | Delete a manual planning row | Yes |
| POST | `/api/planning/access` | Change planning access | Yes |
| GET | `/api/access/me` | Read effective permissions and scope | Yes |
| GET/POST | `/api/access/supervisor-permissions` | Read/update configurable supervisor permissions | Yes |
| GET/POST | `/api/access/planning` | Read/update planning access list | Yes |

Account creation, imports, role changes and permission changes must remain server-authorized. Managers must not be able to grant administrator or manager privileges. The primary administrator must remain protected from downgrade, disablement or archival.

## 6. Migration and operational routes

| Method | Path | Purpose | Current Worker route |
| --- | --- | --- | --- |
| GET | `/api/health` | Process health | Yes |
| GET | `/api/ready` | Database readiness | Yes |
| POST | `/api/migration/preview` | Validate and reconcile a local backup without writing | Yes |
| POST | `/api/migration/prepare` | Acquire a resumable import batch | Yes |
| GET | `/api/migration/state` | Read import state | Yes |
| POST | `/api/migration/chunk` | Write an idempotent import chunk | Yes |
| POST | `/api/migration/finalize` | Verify and finalize import | Yes |
| POST | `/api/migration/rollback` | Roll back only verified imported rows | Yes |

Migration routes are administrative infrastructure, not normal application CRUD. They must retain explicit authorization, source digest verification, account mapping confirmation, idempotent chunk receipts, relationship validation, write locks and safe rollback semantics.

## 7. Stable error envelope

The current client recognizes machine-readable errors such as:

- `authentication_required`
- `forbidden`
- `migration_in_progress`
- `data_record_version_conflict`
- `data_mutation_conflict`
- `active_timer_already_exists`
- `active_timer_not_found`
- `pause_slot_already_used`
- `leave_period_conflict`
- `invalid_operation_id`

New adapters should preserve stable error codes and HTTP status semantics. Human-readable messages may be localized by the client; they must not be the only machine-readable signal.

## 8. Known client-side cutover gaps

The existence of a route and a client method does not mean the React application uses it. At this revision:

- Main login/session initialization still uses `storageService`; the Cloudflare auth client is only used by the separate migration panel.
- Main bootstrap and screen state still read localStorage.
- Main workflow handlers in `App.tsx` still invoke `storageService` directly.
- The Cloudflare data client has typed methods for several workflow routes, but it is not the application's active repository.
- A second server adapter does not yet exist.

Before enabling server mode, inventory every `storageService` operation called by `App.tsx` and its child views, map it to a typed API use case, and verify that server authorization and persistence exist. Any missing operation must be implemented and tested before the corresponding UI is enabled in server mode.

## 9. Adapter conformance requirements

Every future server implementation must pass the same contract suite for:

1. Authentication, session expiry, logout and account status.
2. Role and permission enforcement, including object-level data scope.
3. Employee state transitions and timer consistency.
4. Workflow validation and concurrent updates.
5. Operation idempotency and safe retry after network interruption.
6. Audit records and transactional consistency.
7. Bootstrap scope and forbidden-data exclusion.
8. Migration/export/import and backup restoration.
9. Stable HTTP status and error-code behavior.

A new database adapter must not require React component changes or changes to business rules. Only deployment configuration and infrastructure implementation should differ.
