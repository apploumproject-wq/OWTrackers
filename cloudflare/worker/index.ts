import { canAccessPlanning, resolveEffectivePermissions } from "./access-control";
import { filterBootstrapCollection, resolveAccessibleProjectIds, type BootstrapAccount, type BootstrapActor } from "./data-bootstrap";
import { resolveDataScope, type ScopeRole, type ScopeTeam } from "./data-scope";
import { buildAccountReconciliationPlan, type DestinationMigrationAccount, type SourceMigrationAccount } from "./migration-reconcile";
import { remapMigrationUserIds } from "./migration-remap";
import { buildMigrationImportPlan, type MigrationImportChunk } from "./migration-import-plan";
import { findMigrationDestinationConflicts } from "./migration-destination-conflicts";
import { buildMigrationImportManifest } from "./migration-import-manifest";
import { acquireMigrationBatch, type MigrationBatchAcquireResult } from "./migration-import-acquire";
import { verifyMigrationChunk, type MigrationImportManifest } from "./migration-import-manifest";
import { applyImportChunkIdempotently } from "./migration-import-write";
import { finalizeMigrationBatch } from "./migration-import-finalize";
import { rollbackMigrationBatch } from "./migration-import-rollback";
import { stableJson } from "./migration-import-manifest";
import { validateMigrationRelations } from "./migration-relations";
import { hasBlockingMigration } from "./migration-write-guard";
import { buildGlobalDataMutationStatements, type DataMutationRequest, type ExistingDataMutationRecord } from "./data-mutations";
import { digestDataMutationRequest, isValidDataMutationOperationId, saltedMutationFingerprint } from "./data-mutation-idempotency";
import { buildUserProjectAssignmentStatements, type UserProjectAssignmentRow } from "./user-project-assignments";
import { buildExcelUserImportPlan, type ExcelUserImportRow, type ExistingImportUser } from "./user-import";
import { applyActiveTimerPatch, computeLivePresenceSeconds, createEmptyShiftState, parseShiftStatePayload, transitionShiftStatus, type ShiftStateForTransition } from "./shift-state";
import { completeActiveShiftTimer } from "./shift-activity";
import {
  buildCreatedLeaveRecord,
  buildUpdatedLeaveRecord,
  canManageLeaveTarget,
  hasApprovedLeaveConflict,
  normalizeLeavePeriod,
  type LeaveAccountScope,
  type LeaveRecordShape,
  type LeaveTeamScope,
} from "./leave-management";
interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}
interface D1DatabaseLike {
  prepare(query: string): D1Statement;
  batch<T = unknown>(statements: D1Statement[]): Promise<T[]>;
}
export interface Env {
  DB: D1DatabaseLike;
  APP_ORIGIN?: string;
  SESSION_TTL_HOURS?: string;
  SETUP_SECRET?: string;
}

type UserRow = {
  id: string;
  username: string | null;
  username_normalized: string | null;
  matricule: string | null;
  matricule_normalized: string | null;
  email: string | null;
  email_normalized: string | null;
  full_name: string;
  role: string;
  account_status: string;
  is_primary_admin: number;
  password_hash: string;
  profile_json: string;
  updated_at: string;
};
const COOKIE_NAME = "__Host-owtrackers_session";
const PBKDF2_ITERATIONS = 310000;
const encoder = new TextEncoder();
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store, max-age=0",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
};

function json(data: unknown, status = 200, extra: HeadersInit = {}): Response {
  const headers = new Headers(JSON_HEADERS);
  new Headers(extra).forEach((value, key) => headers.set(key, value));
  return new Response(JSON.stringify(data), { status, headers });
}
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function sha256(value: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}
async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    material,
    256
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(new Uint8Array(bits))}`;
}
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 1000000) return false;
  try {
    const salt = base64ToBytes(parts[2]);
    const expected = base64ToBytes(parts[3]);
    const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: new Uint8Array(salt).buffer as ArrayBuffer, iterations }, material, expected.length * 8
    ));
    if (bits.length !== expected.length) return false;
    let difference = 0;
    for (let i = 0; i < bits.length; i++) difference |= bits[i] ^ expected[i];
    return difference === 0;
  } catch {
    return false;
  }
}
async function verifyLegacyPassword(password: string, stored: string): Promise<boolean> {
  const separator = stored.indexOf("$");
  if (separator <= 0) return false;
  const salt = stored.slice(0, separator);
  const expected = stored.slice(separator + 1);
  if (!/^[a-f0-9]{32}$/i.test(salt) || !/^[a-f0-9]{64}$/i.test(expected)) return false;
  const actual = await sha256(`${salt}:${password}`);
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < actual.length; i++) difference |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}
function cookieValue(request: Request, name: string): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}
function sessionCookie(token: string, maxAge: number): string {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
function sameOrigin(request: Request, env: Env): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return request.method === "GET";
  const expected = env.APP_ORIGIN || new URL(request.url).origin;
  return origin === expected;
}
async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) return null;
  try {
    const value: unknown = await request.json();
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
function userResponse(user: UserRow): Record<string, unknown> {
  let profile: Record<string, unknown> = {};
  try { profile = JSON.parse(user.profile_json) as Record<string, unknown>; } catch { /* invalid profile is ignored */ }
  return {
    ...profile,
    id: user.id,
    username: user.username ?? undefined,
    matricule: user.matricule ?? undefined,
    fullName: user.full_name,
    email: user.email ?? undefined,
    role: user.role,
    isPrimaryAdmin: user.is_primary_admin === 1,
  };
}

async function readJsonLimited(
  request: Request,
  maxBytes: number,
): Promise<{ value: Record<string, unknown> | null; error?: string }> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return { value: null, error: "body_too_large" };
  const reader = request.body?.getReader();
  if (!reader) return { value: null, error: "empty_request_body" };
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    totalBytes += part.value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      return { value: null, error: "body_too_large" };
    }
    chunks.push(part.value);
  }
  const joined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(joined)) as unknown; }
  catch { return { value: null, error: "invalid_json" }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { value: null, error: "invalid_json" };
  return { value: parsed as Record<string, unknown> };
}

async function currentUser(request: Request, env: Env): Promise<UserRow | null> {
  const token = cookieValue(request, COOKIE_NAME);
  if (!token || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?
       AND u.account_status = 'actif' LIMIT 1`
  ).bind(tokenHash, new Date().toISOString()).first<UserRow>();
  return row;
}
function constantTimeEqual(left: string, right: string): boolean {
  if (!left || !right || left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}
function validUsername(value: string): boolean {
  return value.length >= 2 && value.length <= 80 && !/\s/.test(value);
}

const MIGRATION_STATIC_KEYS = new Set([
  "owtrackers_admin_config_v1", "owtrackers_schedules_v2", "owtrackers_outing_requests_v2",
  "owtrackers_companies_v1", "owtrackers_tasks_v1", "owtrackers_company_task_map_v1",
  "owtrackers_accounts_v2", "owtrackers_teams_v2", "owtrackers_supervisor_perms_v1",
  "owtrackers_ref_times_v1", "owtrackers_objectives_v2", "owtrackers_qc_criteria_v1",
  "owtrackers_qc_records_v2", "owtrackers_correction_requests_v2", "owtrackers_audit_logs_v2",
  "owtrackers_projects_v1", "owtrackers_form_templates_v1", "owtrackers_leaves_v1",
  "owtrackers_planning_manual_rows_v1", "owtrackers_planning_day_counts_v1",
  "owtrackers_planning_access_users_v1",
]);
function allowedMigrationKey(key: string): boolean {
  return MIGRATION_STATIC_KEYS.has(key) ||
    (key.startsWith("owtrackers_shift_v2_") && key.length > "owtrackers_shift_v2_".length) ||
    (key.startsWith("owtrackers_activities_v3_") && key.length > "owtrackers_activities_v3_".length);
}
function migrationRecordCount(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") return Object.keys(value).length;
  return 1;
}
function validateMigrationEnvelope(value: unknown): { keyCount: number; recordCount: number; accountCount: number; primaryAdminCount: number; errors: string[] } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const backup = value as Record<string, unknown>;
  if (backup.format !== "owtrackers-local-backup" || backup.version !== 1 || backup.app !== "OWTrackers" ||
      typeof backup.createdAt !== "string" || Number.isNaN(Date.parse(backup.createdAt)) ||
      typeof backup.sourceOrigin !== "string" || backup.sourceOrigin.length > 500 ||
      !backup.entries || typeof backup.entries !== "object" || Array.isArray(backup.entries) ||
      !backup.summary || typeof backup.summary !== "object" || Array.isArray(backup.summary)) return null;
  const entries = backup.entries as Record<string, unknown>;
  const keys = Object.keys(entries);
  if (keys.length > 64 || keys.some((key) => !allowedMigrationKey(key))) return null;
  const summary = backup.summary as Record<string, unknown>;
  if (summary.keyCount !== keys.length || typeof summary.recordCount !== "number" ||
      !Number.isSafeInteger(summary.recordCount) || summary.recordCount < 0 ||
      typeof summary.jsonBytes !== "number" || !Number.isSafeInteger(summary.jsonBytes) || summary.jsonBytes < 0) return null;
  const errors: string[] = [];
  // Version 1 exports every static data key, using explicit defaults for
  // absent localStorage values. Missing a key therefore means the backup is
  // incomplete, not an empty collection.
  for (const key of MIGRATION_STATIC_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(entries, key)) errors.push("MISSING_STATIC_KEY:" + key);
  }
  const arrays = [
    "owtrackers_schedules_v2", "owtrackers_outing_requests_v2", "owtrackers_companies_v1",
    "owtrackers_tasks_v1", "owtrackers_accounts_v2", "owtrackers_teams_v2",
    "owtrackers_ref_times_v1", "owtrackers_objectives_v2", "owtrackers_qc_criteria_v1",
    "owtrackers_qc_records_v2", "owtrackers_correction_requests_v2", "owtrackers_audit_logs_v2",
    "owtrackers_projects_v1", "owtrackers_form_templates_v1", "owtrackers_leaves_v1",
    "owtrackers_planning_manual_rows_v1",
  ];
  for (const key of arrays) {
    if (entries[key] !== undefined && !Array.isArray(entries[key])) errors.push("INVALID_COLLECTION_TYPE:" + key);
  }
  for (const key of ["owtrackers_admin_config_v1", "owtrackers_company_task_map_v1", "owtrackers_planning_day_counts_v1"]) {
    if (entries[key] !== undefined && (!entries[key] || typeof entries[key] !== "object" || Array.isArray(entries[key]))) {
      errors.push("INVALID_OBJECT_TYPE:" + key);
    }
  }
  for (const key of Object.keys(entries)) {
    if (key.startsWith("owtrackers_shift_v2_") &&
        (!entries[key] || typeof entries[key] !== "object" || Array.isArray(entries[key]))) errors.push("INVALID_SHIFT:" + key);
    if (key.startsWith("owtrackers_activities_v3_") && !Array.isArray(entries[key])) errors.push("INVALID_ACTIVITIES:" + key);
  }
  const accounts = Array.isArray(entries.owtrackers_accounts_v2) ? entries.owtrackers_accounts_v2 : [];
  const primaryAdminCount = accounts.filter((item) =>
    Boolean(item) && typeof item === "object" && !Array.isArray(item) &&
    (item as Record<string, unknown>).isPrimaryAdmin === true
  ).length;
  if (!accounts.length) errors.push("NO_ACCOUNTS");
  if (primaryAdminCount !== 1) errors.push("PRIMARY_ADMIN_COUNT");
  const stringListKeys = [
    "owtrackers_supervisor_perms_v1",
    "owtrackers_planning_access_users_v1",
  ];
  for (const key of stringListKeys) {
    const value = entries[key];
    if (value === undefined) continue;
    if (!Array.isArray(value)) {
      errors.push("INVALID_STRING_LIST:" + key);
      continue;
    }
    const seen = new Set<string>();
    value.forEach((item, index) => {
      if (typeof item !== "string" || !item.trim()) {
        errors.push("INVALID_STRING_LIST_ITEM:" + key + ":" + index);
      } else if (seen.has(item)) {
        errors.push("DUPLICATE_STRING_LIST_ITEM:" + key + ":" + item);
      } else {
        seen.add(item);
      }
    });
  }
  for (const [key, collection] of Object.entries(entries)) {
    if (!Array.isArray(collection) || stringListKeys.includes(key)) continue;
    const ids = new Set<string>();
    collection.forEach((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        errors.push("INVALID_RECORD:" + key + ":" + index);
        return;
      }
      const record = item as Record<string, unknown>;
      // Local schedule rows have no id field; userId is their stable key.
      const id = key === "owtrackers_schedules_v2" ? record.userId : record.id;
      if (typeof id !== "string" || !id.trim()) {
        errors.push((key === "owtrackers_schedules_v2" ? "MISSING_SCHEDULE_USER_ID:" : "MISSING_ID:") + key + ":" + index);
      } else if (ids.has(id)) {
        errors.push("DUPLICATE_ID:" + key + ":" + id);
      } else {
        ids.add(id);
      }
    });
  }
  const recordCount = Object.values(entries).reduce<number>((sum, item) => sum + migrationRecordCount(item), 0);
  if (summary.recordCount !== recordCount) errors.push("SUMMARY_RECORD_COUNT_MISMATCH");
  return { keyCount: keys.length, recordCount, accountCount: accounts.length, primaryAdminCount, errors };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === "GET" && path === "/api/health") {
      return json({ ok: true, service: "owtrackers-api" });
    }
    if (request.method === "GET" && path === "/api/ready") {
      try {
        await env.DB.prepare("SELECT 1 AS ready").first();
        return json({ ok: true, database: "connected" });
      } catch {
        return json({ ok: false, database: "unavailable" }, 503);
      }
    }
    if (!path.startsWith("/api/")) return json({ error: "not_found" }, 404);
    if (!["GET", "POST"].includes(request.method)) return json({ error: "method_not_allowed" }, 405);
    if (!sameOrigin(request, env)) return json({ error: "origin_not_allowed" }, 403);

    try {
      if (request.method === "GET" && path === "/api/auth/status") {
        const admin = await env.DB.prepare("SELECT id FROM users WHERE is_primary_admin = 1 LIMIT 1").first();
        return json({ initialized: Boolean(admin) });
      }

      if (request.method === "POST" && path === "/api/auth/setup") {
        if (!env.SETUP_SECRET || !constantTimeEqual(request.headers.get("x-owtrackers-setup-key") ?? "", env.SETUP_SECRET)) {
          return json({ error: "setup_not_authorized" }, 403);
        }
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const username = typeof body.username === "string" ? body.username.trim() : "";
        const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (!validUsername(username)) return json({ error: "Identifiant invalide : 2 caractères minimum, sans espace." }, 400);
        if (fullName.length < 2 || fullName.length > 160) return json({ error: "Nom complet invalide." }, 400);
        if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return json({ error: "Adresse e-mail invalide." }, 400);
        if (password.length < 12 || password.length > 256) return json({ error: "Le mot de passe doit contenir au moins 12 caractères." }, 400);
        const passwordHash = await hashPassword(password);
        const idBytes = crypto.getRandomValues(new Uint8Array(16));
        const userId = `usr_${hex(idBytes)}`;
        const now = new Date().toISOString();
        const profile = {
          jobTitle: "Administrateur principal", hireDate: now.slice(0, 10),
          site: "Direction", teamId: "", supervisorId: "",
          plannedStart: "08:30", plannedEnd: "18:00", restDays: ["Samedi", "Dimanche"],
          status: "absent", dossiersToday: 0, presenceSecondsToday: 0,
          productiveSecondsToday: 0, pauseSecondsToday: 0,
        };
        const inserted = await env.DB.prepare(
          `INSERT INTO users (
             id, username, username_normalized, email, email_normalized, full_name,
             role, account_status, is_primary_admin, password_hash, profile_json
           )
           SELECT ?, ?, ?, ?, ?, ?, 'admin', 'actif', 1, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM users WHERE is_primary_admin = 1)
             AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))`
        ).bind(userId, username, username.toLowerCase(), email || null, email || null, fullName, passwordHash, JSON.stringify(profile)).run();
        if (!inserted.success || (inserted.meta?.changes ?? 0) !== 1) {
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          return json({ error: "L’initialisation est déjà effectuée." }, 409);
        }
        const token = bytesToBase64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
        const ttl = 12 * 60 * 60;
        const expires = new Date(Date.now() + ttl * 1000).toISOString();
        await env.DB.prepare(
          "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)"
        ).bind(await sha256(token), userId, now, expires, now).run();
        return json({ user: { ...profile, id: userId, username, fullName, email: email || undefined, role: "admin", isPrimaryAdmin: true } }, 201, { "set-cookie": sessionCookie(token, ttl) });
      }

      if (request.method === "POST" && path === "/api/auth/login") {
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const identifier = typeof body.identifier === "string" ? body.identifier.trim().toLowerCase() : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (!identifier || identifier.length > 254 || !password || password.length > 256) return json({ error: "Identifiant ou mot de passe incorrect." }, 400);
        const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
        const attemptKey = await sha256(`${identifier}| ${ip}`);
        await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at < ?").bind(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).run();
        const attempts = await env.DB.prepare(
          "SELECT COUNT(*) AS total FROM login_attempts WHERE attempt_key = ? AND attempted_at > ?"
        ).bind(attemptKey, new Date(Date.now() - 15 * 60 * 1000).toISOString()).first<{ total: number }>();
        if ((attempts?.total ?? 0) >= 10) return json({ error: "Trop de tentatives. Réessayez dans 15 minutes." }, 429);
        const identifierMatches = await env.DB.prepare(
          `SELECT COUNT(*) AS total FROM users
           WHERE username_normalized = ? OR matricule_normalized = ? OR email_normalized = ?`
        ).bind(identifier, identifier, identifier).first<{ total: number }>();
        if ((identifierMatches?.total ?? 0) > 1) {
          // Cross-field collisions (for example one user's username matching
          // another user's email) must never select an arbitrary account.
          return json({ error: "Identifiant ou mot de passe incorrect." }, 401);
        }
        const account = await env.DB.prepare(
          `SELECT * FROM users WHERE username_normalized = ?
             OR matricule_normalized = ? OR email_normalized = ? LIMIT 1`
        ).bind(identifier, identifier, identifier).first<UserRow>();
        const isCurrentHash = account?.password_hash.startsWith("pbkdf2$") ?? false;
        const valid = account
          ? isCurrentHash
            ? await verifyPassword(password, account.password_hash)
            : await verifyLegacyPassword(password, account.password_hash)
          : false;
        if (!account || !valid) {
          await env.DB.prepare("INSERT INTO login_attempts (attempt_key) VALUES (?)").bind(attemptKey).run();
          return json({ error: "Identifiant ou mot de passe incorrect." }, 401);
        }
        if (account.account_status !== "actif") {
          return json({ error: account.account_status === "archive" ? "Ce compte est archivé. Contactez un administrateur." : "Ce compte est désactivé. Contactez un administrateur." }, 403);
        }
        await env.DB.prepare("DELETE FROM login_attempts WHERE attempt_key = ?").bind(attemptKey).run();
        if (!isCurrentHash && !(await hasBlockingMigration(env.DB))) {
          const upgradedHash = await hashPassword(password);
          await env.DB.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))")
            .bind(upgradedHash, new Date().toISOString(), account.id).run();
        }
        const token = bytesToBase64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
        const ttlHours = Math.min(24, Math.max(1, Number(env.SESSION_TTL_HOURS ?? 12) || 12));
        const ttl = ttlHours * 60 * 60;
        const now = new Date().toISOString();
        await env.DB.prepare(
          "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)"
        ).bind(await sha256(token), account.id, now, new Date(Date.now() + ttl * 1000).toISOString(), now).run();
        return json({ user: userResponse(account) }, 200, { "set-cookie": sessionCookie(token, ttl) });
      }

      if (request.method === "GET" && path === "/api/auth/me") {
        const user = await currentUser(request, env);
        return user ? json({ user: userResponse(user) }) : json({ user: null }, 401);
      }

      if (request.method === "POST" && path === "/api/auth/logout") {
        const token = cookieValue(request, COOKIE_NAME);
        if (token) {
          await env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL")
            .bind(new Date().toISOString(), await sha256(token)).run();
        }
        return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
      }



      // Server-side backup validation only. This endpoint deliberately performs
      // no D1 writes; actual import requires the separately confirmed primary-admin mapping.
      if (request.method === "POST" && path === "/api/migration/preview") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (actor.role !== "admin") return json({ error: "forbidden" }, 403);
        if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
          return json({ error: "content_type_must_be_json" }, 415);
        }
        const declaredLength = Number(request.headers.get("content-length") ?? "0");
        if (declaredLength > 50 * 1024 * 1024) return json({ error: "backup_too_large" }, 413);
        const reader = request.body?.getReader();
        if (!reader) return json({ error: "empty_request_body" }, 400);
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          totalBytes += part.value.byteLength;
          if (totalBytes > 50 * 1024 * 1024) {
            await reader.cancel();
            return json({ error: "backup_too_large" }, 413);
          }
          chunks.push(part.value);
        }
        const joined = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
        const raw = new TextDecoder("utf-8", { fatal: true }).decode(joined);
        let backup: unknown;
        try { backup = JSON.parse(raw) as unknown; } catch { return json({ error: "invalid_json" }, 400); }
        const report = validateMigrationEnvelope(backup);
        if (!report) return json({ error: "invalid_backup_envelope_or_keys" }, 400);
        const backupEntries = (backup as { entries: Record<string, unknown> }).entries;
        const sourceAccounts = Array.isArray(backupEntries.owtrackers_accounts_v2)
          ? backupEntries.owtrackers_accounts_v2.filter((item): item is SourceMigrationAccount =>
              Boolean(item) && typeof item === "object" && !Array.isArray(item))
          : [];
        const destinationRows = await env.DB.prepare(
          "SELECT id, username, matricule, email, role, is_primary_admin FROM users"
        ).all<Record<string, unknown>>();
        const destinationAccounts: DestinationMigrationAccount[] = (destinationRows.results ?? []).map((row) => ({
          id: String(row.id),
          username: typeof row.username === "string" ? row.username : null,
          matricule: typeof row.matricule === "string" ? row.matricule : null,
          email: typeof row.email === "string" ? row.email : null,
          role: String(row.role),
          isPrimaryAdmin: row.is_primary_admin === 1,
        }));
        const accountReconciliation = buildAccountReconciliationPlan(sourceAccounts, destinationAccounts);
        // Build a tentative, deterministic identity map for diagnostics only.
        // The primary administrator candidate is included for relationship
        // validation, but remains unconfirmed and can never enable import.
        const sourceToTargetUserIds: Record<string, string> = {};
        for (const item of accountReconciliation.items) {
          if (item.status === "match_existing" && item.targetUserId) {
            sourceToTargetUserIds[item.sourceUserId] = item.targetUserId;
          } else if (item.status === "create_new") {
            // New accounts retain their source ID; reconciliation has already
            // rejected an unconfirmed destination ID collision.
            sourceToTargetUserIds[item.sourceUserId] = item.sourceUserId;
          } else if (item.status === "primary_admin_confirmation_required" && item.targetUserId) {
            sourceToTargetUserIds[item.sourceUserId] = item.targetUserId;
          }
        }
        const remapping = remapMigrationUserIds(backupEntries, sourceToTargetUserIds);
        const relationshipReport = validateMigrationRelations(remapping.entries);
        const newUserTargetIds = new Set(
          accountReconciliation.items
            .filter((item) => item.status === "create_new")
            .map((item) => item.sourceUserId),
        );
        const importPlan = buildMigrationImportPlan(
          backupEntries,
          sourceToTargetUserIds,
          newUserTargetIds,
        );
        const remappingPlan = {
          valid: remapping.valid,
          remappedUserCount: remapping.remappedUserCount,
          issues: remapping.issues,
          primaryAdminMappingRequiresConfirmation: accountReconciliation.requiresPrimaryAdminConfirmation,
        };
        const importPlanReport = {
          valid: importPlan.valid,
          totalRecordCount: importPlan.totalRecordCount,
          countsByCollection: importPlan.countsByCollection,
          issues: importPlan.issues,
        };
        const digest = await sha256(JSON.stringify(backup));
        return json({
          previewOnly: true,
          writesPerformed: false,
          digest,
          ...report,
          valid: report.errors.length === 0,
          readyForImport: report.errors.length === 0 && accountReconciliation.safeToPrepare &&
            remapping.valid && relationshipReport.valid && importPlan.valid,
          accountReconciliation,
          remappingPlan,
          relationshipReport,
          importPlan: importPlanReport,
          warnings: ["SERVER_PREVIEW_ONLY", "PRIMARY_ADMIN_CONFIRMATION_REQUIRED", "NO_DATA_WRITTEN"],
        });
      }


      if (request.method === "POST" && path === "/api/migration/prepare") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (actor.role !== "admin") return json({ error: "forbidden" }, 403);
        if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
          return json({ error: "content_type_must_be_json" }, 415);
        }
        const parsed = await readJsonLimited(request, 50 * 1024 * 1024);
        if (parsed.error || !parsed.value) {
          return json({ error: parsed.error ?? "invalid_json" }, parsed.error === "body_too_large" ? 413 : 400);
        }
        const body = parsed.value;
        const backup = body.backup;
        const report = validateMigrationEnvelope(backup);
        if (!report || report.errors.length) return json({ error: "invalid_backup_envelope_or_keys" }, 400);
        if (!backup || typeof backup !== "object" || Array.isArray(backup)) return json({ error: "invalid_backup" }, 400);
        const backupObject = backup as Record<string, unknown>;
        const sourceDigest = await sha256(JSON.stringify(backup));
        if (typeof body.sourceDigest !== "string" || body.sourceDigest !== sourceDigest) {
          return json({ error: "source_digest_mismatch" }, 409);
        }
        const respondWithExistingBatch = async (id: string, status: string) => {
          const stored = await env.DB.prepare(
            "SELECT user_mapping_json, manifest_json FROM migration_import_state WHERE batch_id = ?"
          ).bind(id).first<{ user_mapping_json: string; manifest_json: string }>();
          if (!stored) return json({ error: "migration_state_missing" }, 409);
          let storedManifest: MigrationImportManifest;
          let storedMapping: Record<string, string>;
          try {
            storedManifest = JSON.parse(stored.manifest_json) as MigrationImportManifest;
            storedMapping = JSON.parse(stored.user_mapping_json) as Record<string, string>;
          } catch {
            return json({ error: "migration_state_invalid" }, 500);
          }
          if (!storedManifest || storedManifest.sourceDigest !== sourceDigest ||
              !Number.isSafeInteger(storedManifest.totalRecordCount) || storedManifest.totalRecordCount < 0 ||
              !Array.isArray(storedManifest.chunks) ||
              storedManifest.chunks.some((item) => !item || !Array.isArray(item.recordIds) ||
                item.recordIds.some((id) => typeof id !== "string" || !id.trim())) ||
              !storedMapping || typeof storedMapping !== "object" || Array.isArray(storedMapping) ||
              Object.entries(storedMapping).some(([key, value]) =>
                !key.trim() || typeof value !== "string" || !value.trim())) {
            return json({ error: "migration_state_invalid" }, 500);
          }
          const newUserTargetIds = [...new Set(
            storedManifest.chunks.filter((item) => item.target === "users").flatMap((item) => item.recordIds),
          )];
          return json({
            batchId: id,
            status,
            resumed: true,
            sourceDigest,
            totalRecordCount: storedManifest.totalRecordCount,
            chunkCount: storedManifest.chunks.length,
            userMapping: storedMapping,
            newUserTargetIds,
          });
        };
        const existingBatch = await env.DB.prepare(
          "SELECT b.id, b.status, s.batch_id FROM migration_batches b JOIN migration_import_state s ON s.batch_id = b.id WHERE b.source_digest = ? AND b.status <> 'rolled_back' LIMIT 1"
        ).bind(sourceDigest).first<{ id: string; status: string; batch_id: string }>();
        if (existingBatch) {
          if (!["running", "failed", "completed"].includes(existingBatch.status)) {
            return json({ error: "invalid_existing_migration_status" }, 409);
          }
          return respondWithExistingBatch(existingBatch.id, existingBatch.status);
        }
        const entries = backupObject.entries as Record<string, unknown>;
        const sourceAccounts = Array.isArray(entries.owtrackers_accounts_v2)
          ? entries.owtrackers_accounts_v2.filter((item): item is SourceMigrationAccount =>
              Boolean(item) && typeof item === "object" && !Array.isArray(item))
          : [];
        const destinationRows = await env.DB.prepare(
          "SELECT id, username, matricule, email, role, is_primary_admin FROM users ORDER BY id"
        ).all<Record<string, unknown>>();
        const destinationSnapshot = (destinationRows.results ?? []).map((row) => ({
          id: String(row.id),
          username: typeof row.username === "string" ? row.username : null,
          matricule: typeof row.matricule === "string" ? row.matricule : null,
          email: typeof row.email === "string" ? row.email : null,
          role: String(row.role),
          isPrimaryAdmin: row.is_primary_admin === 1,
        }));
        const reconciliation = buildAccountReconciliationPlan(sourceAccounts, destinationSnapshot);
        if (reconciliation.errors.length || !reconciliation.primaryAdminTargetId) {
          return json({ error: "account_reconciliation_failed", details: reconciliation.errors }, 409);
        }
        const primaryAdminSourceId = typeof body.primaryAdminSourceId === "string" ? body.primaryAdminSourceId : "";
        const primaryAdminTargetId = typeof body.primaryAdminTargetId === "string" ? body.primaryAdminTargetId : "";
        if (primaryAdminTargetId !== reconciliation.primaryAdminTargetId) {
          return json({ error: "primary_admin_confirmation_mismatch" }, 409);
        }
        const sourcePrimary = sourceAccounts.filter((account) => account.isPrimaryAdmin === true);
        if (sourcePrimary.length !== 1 || sourcePrimary[0].id !== primaryAdminSourceId) {
          return json({ error: "primary_admin_source_confirmation_mismatch" }, 409);
        }
        if (!body.userMapping || typeof body.userMapping !== "object" || Array.isArray(body.userMapping)) {
          return json({ error: "user_mapping_required" }, 400);
        }
        const suppliedMapping = body.userMapping as Record<string, unknown>;
        const expectedSourceIds = new Set(sourceAccounts.map((account) => account.id));
        if (Object.keys(suppliedMapping).length !== expectedSourceIds.size ||
            Object.keys(suppliedMapping).some((id) => !expectedSourceIds.has(id))) {
          return json({ error: "user_mapping_incomplete_or_unknown" }, 400);
        }
        const userMapping: Record<string, string> = {};
        const targetIds = new Set<string>();
        for (const item of reconciliation.items) {
          const target = suppliedMapping[item.sourceUserId];
          if (typeof target !== "string" || !target.trim() || targetIds.has(target)) {
            return json({ error: "user_mapping_invalid" }, 400);
          }
          let expectedTarget: string | undefined;
          if (item.status === "primary_admin_confirmation_required") expectedTarget = primaryAdminTargetId;
          else if (item.status === "match_existing") expectedTarget = item.targetUserId;
          else if (item.status === "create_new") expectedTarget = item.sourceUserId;
          else return json({ error: "account_reconciliation_conflict" }, 409);
          if (target !== expectedTarget) {
            return json({ error: "user_mapping_does_not_match_reconciliation", sourceUserId: item.sourceUserId }, 409);
          }
          userMapping[item.sourceUserId] = target;
          targetIds.add(target);
        }

        const remapping = remapMigrationUserIds(entries, userMapping);
        if (!remapping.valid) return json({ error: "user_remapping_invalid", issues: remapping.issues }, 409);
        const relationshipReport = validateMigrationRelations(remapping.entries);
        if (!relationshipReport.valid) return json({ error: "migration_relationships_invalid", issues: relationshipReport.issues }, 409);
        const newUserTargetIds = new Set(
          reconciliation.items.filter((item) => item.status === "create_new").map((item) => item.sourceUserId),
        );
        const plan = buildMigrationImportPlan(entries, userMapping, newUserTargetIds);
        if (!plan.valid) return json({ error: "migration_import_plan_invalid", issues: plan.issues }, 409);
        const manifest = await buildMigrationImportManifest(plan, sourceDigest);
        const batchId = "mig_" + hex(crypto.getRandomValues(new Uint8Array(16)));
        const now = new Date().toISOString();
        let acquired: MigrationBatchAcquireResult;
        try {
          acquired = await acquireMigrationBatch(env.DB, {
                    batchId,
                    sourceLabel: typeof backupObject.sourceOrigin === "string"
                      ? backupObject.sourceOrigin.slice(0, 160) : "local-backup",
                    sourceDigest,
                    startedBy: actor.id,
                    summary: {
                      keyCount: report.keyCount,
                      recordCount: report.recordCount,
                      accountCount: report.accountCount,
                      totalImportRecordCount: plan.totalRecordCount,
                    },
                    manifest,
                    userMapping,
                    primaryAdminSourceId,
                    primaryAdminTargetId,
                    createdAt: now,
                  });
          
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (message === "MIGRATION_BATCH_ACQUIRE_NOT_COMMITTED") {
            return json({ error: "migration_in_progress" }, 409);
          }
          if (/unique constraint|constraint failed/i.test(message)) {
            return json({ error: "migration_state_conflict" }, 409);
          }
          throw error;
        }
        if (acquired.status === "existing") {
          return respondWithExistingBatch(acquired.batchId, acquired.batchStatus);
        }

        // The write lock is active now, so no ordinary mutation can race this
        // insert-only destination check. Release an untouched batch immediately
        // if any target key already exists; never leave a failed blocking lock.
        let destinationConflicts: Awaited<ReturnType<typeof findMigrationDestinationConflicts>>;
        try {
          destinationConflicts = await findMigrationDestinationConflicts(env.DB, plan);
        } catch {
          const releasedAt = new Date().toISOString();
          const releaseResults = await env.DB.batch([
            env.DB.prepare(
              "UPDATE migration_batches SET status = 'rolled_back' WHERE id = ? AND status = 'running'"
            ).bind(batchId),
            env.DB.prepare(
              "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, after_json, created_at) SELECT ?, ?, 'migration.preflight_failed', 'migration_batch', ?, ?, ? WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status = 'rolled_back')"
            ).bind(
              "aud_" + batchId.slice(0, 32), actor.id, batchId,
              JSON.stringify({ status: "rolled_back", reason: "DESTINATION_PREFLIGHT_QUERY_FAILED", writesPerformed: false }),
              releasedAt, batchId,
            ),
          ]);
          if (releaseResults.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("MIGRATION_PREFLIGHT_RELEASE_FAILED");
          }
          const released = await env.DB.prepare(
            "SELECT status FROM migration_batches WHERE id = ?"
          ).bind(batchId).first<{ status: string }>();
          if (released?.status !== "rolled_back") throw new Error("MIGRATION_PREFLIGHT_RELEASE_FAILED");
          return json({
            error: "migration_destination_preflight_failed",
            status: "rolled_back",
            writesPerformed: false,
          }, 503);
        }
        if (destinationConflicts.length) {
          const releasedAt = new Date().toISOString();
          const releaseResults = await env.DB.batch([
            env.DB.prepare(
              "UPDATE migration_batches SET status = 'rolled_back' WHERE id = ? AND status = 'running'"
            ).bind(batchId),
            env.DB.prepare(
              "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, after_json, created_at) SELECT ?, ?, 'migration.preflight_conflict', 'migration_batch', ?, ?, ? WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status = 'rolled_back')"
            ).bind(
              "aud_" + batchId.slice(0, 32), actor.id, batchId,
              JSON.stringify({ status: "rolled_back", reason: "DESTINATION_KEY_CONFLICT", conflictCount: destinationConflicts.length }),
              releasedAt, batchId,
            ),
          ]);
          if (releaseResults.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("MIGRATION_PREFLIGHT_RELEASE_FAILED");
          }
          const released = await env.DB.prepare(
            "SELECT status FROM migration_batches WHERE id = ?"
          ).bind(batchId).first<{ status: string }>();
          if (released?.status !== "rolled_back") throw new Error("MIGRATION_PREFLIGHT_RELEASE_FAILED");
          return json({
            error: "migration_destination_conflict",
            status: "rolled_back",
            writesPerformed: false,
            conflicts: destinationConflicts,
          }, 409);
        }

        // Re-read destination identities after the active migration lock exists.
        // If they changed between preview and acquisition, keep the batch failed
        // and blocked rather than importing against a stale account mapping.
        const afterRows = await env.DB.prepare(
          "SELECT id, username, matricule, email, role, is_primary_admin FROM users ORDER BY id"
        ).all<Record<string, unknown>>();
        const afterSnapshot = (afterRows.results ?? []).map((row) => ({
          id: String(row.id),
          username: typeof row.username === "string" ? row.username : null,
          matricule: typeof row.matricule === "string" ? row.matricule : null,
          email: typeof row.email === "string" ? row.email : null,
          role: String(row.role),
          isPrimaryAdmin: row.is_primary_admin === 1,
        }));
        if (JSON.stringify(afterSnapshot) !== JSON.stringify(destinationSnapshot)) {
          await env.DB.prepare(
            "UPDATE migration_batches SET status = 'failed' WHERE id = ? AND status = 'running'"
          ).bind(batchId).run();
          return json({ error: "destination_changed_after_lock", batchId, status: "failed" }, 409);
        }
        return json({
          batchId,
          status: "running",
          resumed: false,
          sourceDigest,
          totalRecordCount: manifest.totalRecordCount,
          chunkCount: manifest.chunks.length,
          countsByCollection: plan.countsByCollection,
          userMapping,
          newUserTargetIds: [...newUserTargetIds],
        }, 201);
      }


      if (request.method === "GET" && path === "/api/migration/state") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (actor.role !== "admin") return json({ error: "forbidden" }, 403);
        const batchId = url.searchParams.get("batchId") ?? "";
        if (!batchId || batchId.length > 100) return json({ error: "invalid_batch_id" }, 400);
        const state = await env.DB.prepare(
          "SELECT b.status, b.source_digest, b.summary_json, s.manifest_json FROM migration_batches b LEFT JOIN migration_import_state s ON s.batch_id = b.id WHERE b.id = ?"
        ).bind(batchId).first<{ status: string; source_digest: string | null; summary_json: string; manifest_json: string | null }>();
        if (!state) return json({ error: "migration_not_found" }, 404);
        if (!state.manifest_json) return json({ error: "migration_state_missing" }, 409);
        let manifest: MigrationImportManifest;
        try { manifest = JSON.parse(state.manifest_json) as typeof manifest; }
        catch { return json({ error: "migration_manifest_invalid" }, 500); }
        if (!manifest || manifest.sourceDigest !== state.source_digest || !Array.isArray(manifest.chunks) || !Number.isSafeInteger(manifest.totalRecordCount)) {
          return json({ error: "migration_manifest_invalid" }, 500);
        }
        const receipts = await env.DB.prepare(
          "SELECT chunk_key, received_digest, record_count, imported_at FROM migration_import_chunks WHERE batch_id = ? ORDER BY chunk_key"
        ).bind(batchId).all<{ chunk_key: string; received_digest: string; record_count: number; imported_at: string }>();
        const receiptMap = new Map((receipts.results ?? []).map((item) => [item.chunk_key, item]));
        const chunks = manifest.chunks.map((expected) => {
          const receipt = receiptMap.get(expected.chunkKey);
          const complete = Boolean(receipt && receipt.received_digest === expected.contentDigest &&
            receipt.record_count === expected.recordCount);
          return {
            chunkKey: expected.chunkKey,
            target: expected.target,
            collection: expected.collection,
            chunkIndex: expected.chunkIndex,
            recordCount: expected.recordCount,
            status: complete ? "imported" : receipt ? "conflict" : "pending",
          };
        });
        const importedRecordCount = chunks.reduce((sum, item) => item.status === "imported" ? sum + item.recordCount : sum, 0);
        return json({
          batchId,
          status: state.status,
          sourceDigest: state.source_digest,
          summary: JSON.parse(state.summary_json),
          totalRecordCount: manifest.totalRecordCount,
          importedRecordCount,
          chunkCount: chunks.length,
          importedChunkCount: chunks.filter((item) => item.status === "imported").length,
          chunks,
        });
      }

      if (request.method === "POST" && path === "/api/migration/chunk") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (actor.role !== "admin") return json({ error: "forbidden" }, 403);
        if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
          return json({ error: "content_type_must_be_json" }, 415);
        }
        const parsed = await readJsonLimited(request, 5 * 1024 * 1024);
        if (parsed.error || !parsed.value) {
          return json({ error: parsed.error ?? "invalid_json" }, parsed.error === "body_too_large" ? 413 : 400);
        }
        const body = parsed.value;
        const batchId = typeof body.batchId === "string" ? body.batchId : "";
        const contentDigest = typeof body.contentDigest === "string" ? body.contentDigest : "";
        if (!batchId || batchId.length > 100 || !/^[a-f0-9]{64}$/.test(contentDigest) ||
            !body.chunk || typeof body.chunk !== "object" || Array.isArray(body.chunk)) {
          return json({ error: "invalid_chunk_request" }, 400);
        }
        const state = await env.DB.prepare(
          "SELECT b.status, b.started_by, b.source_digest, s.manifest_json FROM migration_batches b JOIN migration_import_state s ON s.batch_id = b.id WHERE b.id = ?"
        ).bind(batchId).first<{ status: string; started_by: string; source_digest: string; manifest_json: string }>();
        if (!state) return json({ error: "migration_not_found" }, 404);
        if (state.status !== "running" && state.status !== "failed") {
          return json({ error: "migration_not_resumable", status: state.status }, 409);
        }
        let manifest: MigrationImportManifest;
        try { manifest = JSON.parse(state.manifest_json) as typeof manifest; }
        catch { return json({ error: "migration_manifest_invalid" }, 500); }
        if (!manifest || manifest.sourceDigest !== state.source_digest || !Array.isArray(manifest.chunks)) return json({ error: "migration_manifest_invalid" }, 500);
        const chunk = body.chunk as Parameters<typeof verifyMigrationChunk>[0];
        const expected = manifest.chunks.find((item) => item.chunkKey === chunk.chunkKey);
        if (!expected || contentDigest !== expected.contentDigest ||
            !(await verifyMigrationChunk(chunk, expected))) {
          return json({ error: "chunk_does_not_match_manifest" }, 409);
        }
        if (chunk.target !== "users") {
          const userChunks = manifest.chunks.filter((item) => item.target === "users");
          if (userChunks.length) {
            const priorReceipts = await env.DB.prepare(
              "SELECT chunk_key, received_digest, record_count FROM migration_import_chunks WHERE batch_id = ?"
            ).bind(batchId).all<{ chunk_key: string; received_digest: string; record_count: number }>();
            const receiptMap = new Map((priorReceipts.results ?? []).map((item) => [item.chunk_key, item]));
            const usersReady = userChunks.every((item) => {
              const receipt = receiptMap.get(item.chunkKey);
              return Boolean(receipt && receipt.received_digest === item.contentDigest &&
                receipt.record_count === item.recordCount);
            });
            if (!usersReady) return json({ error: "user_chunks_required_first" }, 409);
          }
        }
        let result;
        try {
          result = await applyImportChunkIdempotently(
            env.DB,
            batchId,
            chunk,
            expected.contentDigest,
            state.started_by,
            new Date().toISOString(),
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (message === "CHUNK_RECEIPT_CONFLICT") {
            return json({ error: "chunk_receipt_conflict" }, 409);
          }
          if (message === "IMPORT_BATCH_NOT_ACTIVE") {
            return json({ error: "migration_not_resumable" }, 409);
          }
          if (message === "IMPORT_BATCH_REPORTED_FAILURE" || /constraint failed|unique constraint|foreign key constraint/i.test(message)) {
            return json({ error: "import_record_conflict" }, 409);
          }
          throw error;
        }
        return json({ batchId, chunkKey: chunk.chunkKey, status: result });
      }

      if (request.method === "POST" && path === "/api/migration/finalize") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (actor.role !== "admin") return json({ error: "forbidden" }, 403);
        if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
          return json({ error: "content_type_must_be_json" }, 415);
        }
        const parsed = await readJsonLimited(request, 16 * 1024);
        if (parsed.error || !parsed.value) return json({ error: parsed.error ?? "invalid_json" }, 400);
        const batchId = typeof parsed.value.batchId === "string" ? parsed.value.batchId : "";
        if (!batchId || batchId.length > 100) return json({ error: "invalid_batch_id" }, 400);
        const result = await finalizeMigrationBatch(env.DB, batchId, new Date().toISOString());
        if (result.status === "not_found") return json({ error: "migration_not_found" }, 404);
        if (result.status === "incomplete") return json({ error: "migration_chunks_incomplete", ...result }, 409);
        if (result.status === "not_resumable") return json({ error: "migration_not_resumable", ...result }, 409);
        return json({ batchId, ...result });
      }


      if (request.method === "POST" && path === "/api/migration/rollback") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (actor.role !== "admin") return json({ error: "forbidden" }, 403);
        if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
          return json({ error: "content_type_must_be_json" }, 415);
        }
        const parsed = await readJsonLimited(request, 50 * 1024 * 1024);
        if (parsed.error || !parsed.value) {
          return json({ error: parsed.error ?? "invalid_json" }, parsed.error === "body_too_large" ? 413 : 400);
        }
        const body = parsed.value;
        const batchId = typeof body.batchId === "string" ? body.batchId : "";
        if (!batchId || batchId.length > 100) return json({ error: "invalid_batch_id" }, 400);
        const state = await env.DB.prepare(
          "SELECT b.status, b.started_by, b.source_digest, s.manifest_json, s.user_mapping_json, s.primary_admin_source_id, s.primary_admin_target_id FROM migration_batches b JOIN migration_import_state s ON s.batch_id = b.id WHERE b.id = ?"
        ).bind(batchId).first<{
          status: string; started_by: string; source_digest: string; manifest_json: string;
          user_mapping_json: string; primary_admin_source_id: string; primary_admin_target_id: string;
        }>();
        if (!state) return json({ error: "migration_not_found" }, 404);
        if (state.status === "rolled_back") return json({ batchId, status: "rolled_back", alreadyRolledBack: true });
        if (!["running", "failed", "completed"].includes(state.status)) {
          return json({ error: "migration_not_rollbackable", status: state.status }, 409);
        }
        const backup = body.backup;
        const report = validateMigrationEnvelope(backup);
        if (!report || report.errors.length || !backup || typeof backup !== "object" || Array.isArray(backup)) {
          return json({ error: "invalid_backup_envelope_or_keys" }, 400);
        }
        const sourceDigest = await sha256(JSON.stringify(backup));
        if (sourceDigest !== state.source_digest || body.sourceDigest !== sourceDigest) {
          return json({ error: "source_digest_mismatch" }, 409);
        }
        const backupObject = backup as Record<string, unknown>;
        const entries = backupObject.entries as Record<string, unknown>;
        let storedManifest: MigrationImportManifest;
        let userMapping: Record<string, string>;
        try {
          storedManifest = JSON.parse(state.manifest_json) as MigrationImportManifest;
          userMapping = JSON.parse(state.user_mapping_json) as Record<string, string>;
        } catch {
          return json({ error: "migration_state_invalid" }, 500);
        }
        const sourceAccounts = Array.isArray(entries.owtrackers_accounts_v2)
          ? entries.owtrackers_accounts_v2.filter((item): item is SourceMigrationAccount =>
              Boolean(item) && typeof item === "object" && !Array.isArray(item))
          : [];
        const primaryAccounts = sourceAccounts.filter((item) => item.isPrimaryAdmin === true);
        if (primaryAccounts.length !== 1 ||
            primaryAccounts[0].id !== state.primary_admin_source_id ||
            userMapping[state.primary_admin_source_id] !== state.primary_admin_target_id) {
          return json({ error: "primary_admin_mapping_mismatch" }, 409);
        }
        const newUserTargetIds = new Set(
          storedManifest.chunks.filter((item) => item.target === "users").flatMap((item) => item.recordIds),
        );
        const relationshipReport = validateMigrationRelations(remapMigrationUserIds(entries, userMapping).entries);
        if (!relationshipReport.valid) return json({ error: "migration_relationships_invalid" }, 409);
        const plan = buildMigrationImportPlan(entries, userMapping, newUserTargetIds);
        if (!plan.valid) return json({ error: "migration_import_plan_invalid", issues: plan.issues }, 409);
        const rebuiltManifest = await buildMigrationImportManifest(plan, sourceDigest);
        if (stableJson(rebuiltManifest) !== stableJson(storedManifest)) {
          return json({ error: "backup_does_not_match_migration_manifest" }, 409);
        }
        const receiptRows = await env.DB.prepare(
          "SELECT chunk_key, received_digest, record_count, imported_at FROM migration_import_chunks WHERE batch_id = ? ORDER BY chunk_key"
        ).bind(batchId).all<{
          chunk_key: string; received_digest: string; record_count: number; imported_at: string;
        }>();
        const receipts = receiptRows.results ?? [];
        const rollbackRecords: Array<{
          chunkKey: string; target: MigrationImportChunk["target"]; collection: string;
          recordId: string; ownerUserId: string | null; payload: Record<string, unknown>; importedAt: string;
        }> = [];
        for (const receipt of receipts) {
          const expected = storedManifest.chunks.find((item) => item.chunkKey === receipt.chunk_key);
          const chunk = plan.chunks.find((item) => item.chunkKey === receipt.chunk_key);
          if (!expected || !chunk || expected.contentDigest !== receipt.received_digest ||
              expected.recordCount !== receipt.record_count || chunk.records.length !== receipt.record_count ||
              !(await verifyMigrationChunk(chunk, expected))) {
            return json({ error: "migration_receipt_or_chunk_mismatch" }, 409);
          }
          for (const record of chunk.records) {
            rollbackRecords.push({
              chunkKey: chunk.chunkKey,
              target: chunk.target,
              collection: chunk.collection,
              recordId: record.recordId,
              ownerUserId: record.ownerUserId,
              payload: record.payload,
              importedAt: receipt.imported_at,
            });
          }
        }
        let result;
        try {
          result = await rollbackMigrationBatch(
            env.DB,
            batchId,
            state.started_by,
            actor.id,
            receipts,
            rollbackRecords,
            new Date().toISOString(),
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (/constraint failed|MIGRATION_ROLLBACK_BATCH_FAILED|MIGRATION_ROLLBACK_NOT_COMMITTED/i.test(message)) {
            return json({ error: "rollback_precondition_failed", message: "No rows were removed; the migration remains unchanged." }, 409);
          }
          throw error;
        }
        if (result.status === "not_found") return json({ error: "migration_not_found" }, 404);
        if (result.status === "not_rollbackable") return json({ error: "migration_not_rollbackable", ...result }, 409);
        return json({ batchId, ...result });
      }

      // User listing is admin-only; managers may create employee/supervisor accounts.
      // Password hashes are never included in user API responses.
      if (path === "/api/users") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (request.method === "GET" && actor.role !== "admin") return json({ error: "forbidden" }, 403);
        if (request.method === "POST" && actor.role !== "admin" && actor.role !== "manager") {
          return json({ error: "forbidden" }, 403);
        }
        if (request.method === "POST" && await hasBlockingMigration(env.DB)) {
          return json({ error: "migration_in_progress" }, 503);
        }

        if (request.method === "GET") {
          const rows = await env.DB.prepare(
            "SELECT id, username, matricule, email, full_name AS fullName, role, account_status AS accountStatus, is_primary_admin AS isPrimaryAdmin, profile_json AS profileJson, created_at AS createdAt, updated_at AS updatedAt FROM users ORDER BY full_name COLLATE NOCASE"
          ).all<Record<string, unknown>>();
          const users = (rows.results ?? []).map((row) => {
            let profile: Record<string, unknown> = {};
            try { profile = JSON.parse(String(row.profileJson ?? "{}")) as Record<string, unknown>; } catch { /* ignore malformed profile */ }
            delete row.profileJson;
            return { ...profile, ...row, isPrimaryAdmin: row.isPrimaryAdmin === 1 };
          });
          return json({ users });
        }

        if (request.method === "POST") {
          const body = await readJson(request);
          if (!body) return json({ error: "invalid_json" }, 400);
          const operationId = body.operationId;
          if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
          const username = typeof body.username === "string" ? body.username.trim() : "";
          const matricule = typeof body.matricule === "string" ? body.matricule.trim() : "";
          const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
          const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
          const role = typeof body.role === "string" ? body.role : "";
          const password = typeof body.password === "string" ? body.password : "";
          const allowedRoles = ["admin", "manager", "supervisor", "employee"];
          if (username && !validUsername(username)) return json({ error: "invalid_username" }, 400);
          if (role === "admin" && (typeof username !== "string" || !validUsername(username))) return json({ error: "invalid_username" }, 400);
          if (role !== "admin" && (!matricule || matricule.length > 80 || /\s/.test(matricule))) {
            return json({ error: "invalid_matricule" }, 400);
          }
          if (matricule && (matricule.length > 80 || /\s/.test(matricule))) return json({ error: "invalid_matricule" }, 400);
          if (fullName.length < 2 || fullName.length > 160) return json({ error: "invalid_full_name" }, 400);
          if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return json({ error: "invalid_email" }, 400);
          if (!allowedRoles.includes(role)) return json({ error: "invalid_role" }, 400);
          if (actor.role === "manager" && role !== "employee" && role !== "supervisor") {
            return json({ error: "forbidden" }, 403);
          }
          if (password.length < 12 || password.length > 256) return json({ error: "password_too_short" }, 400);

          const profileInput = body.profile && typeof body.profile === "object" && !Array.isArray(body.profile)
            ? body.profile as Record<string, unknown> : {};
          const scheduledRole = role === "employee" || role === "supervisor";
          let assignedProjectIds: string[] | null = null;
          if (body.assignedProjectIds !== undefined) {
            if (!Array.isArray(body.assignedProjectIds) ||
                body.assignedProjectIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 128)) {
              return json({ error: "invalid_project_assignments" }, 400);
            }
            assignedProjectIds = [...body.assignedProjectIds] as string[];
            if (new Set(assignedProjectIds).size !== assignedProjectIds.length) {
              return json({ error: "duplicate_project_assignment" }, 400);
            }
            if (!scheduledRole) return json({ error: "invalid_project_assignments" }, 400);
            assignedProjectIds.sort();
          }
          const teamId = scheduledRole && typeof profileInput.teamId === "string" ? profileInput.teamId.trim().slice(0, 120) : "";
          const supervisorId = role === "employee" && typeof profileInput.supervisorId === "string"
            ? profileInput.supervisorId.trim().slice(0, 120) : "";
          const plannedStart = typeof profileInput.plannedStart === "string" ? profileInput.plannedStart.slice(0, 5) : "08:00";
          const plannedEnd = typeof profileInput.plannedEnd === "string" ? profileInput.plannedEnd.slice(0, 5) : "17:00";
          const validClock = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
          if (!validClock(plannedStart) || !validClock(plannedEnd)) return json({ error: "invalid_schedule_time" }, 400);
          const validDays = new Set(["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"]);
          const rawRestDays = Array.isArray(profileInput.restDays)
            ? profileInput.restDays.filter((day): day is string => typeof day === "string")
            : [];
          if (rawRestDays.some((day) => !validDays.has(day))) return json({ error: "invalid_rest_days" }, 400);
          const restDays = Array.from(new Set(rawRestDays.length ? rawRestDays : ["Samedi", "Dimanche"]));
          const profileDigest = {
            jobTitle: typeof profileInput.jobTitle === "string" ? profileInput.jobTitle.slice(0, 120) : "",
            hireDate: typeof profileInput.hireDate === "string" ? profileInput.hireDate.slice(0, 10) : null,
            site: typeof profileInput.site === "string" && profileInput.site.trim() ? profileInput.site.slice(0, 120) : "Siège",
            teamId, supervisorId, plannedStart, plannedEnd, restDays,
            dailyTargetDossiers: typeof profileInput.dailyTargetDossiers === "number" && Number.isFinite(profileInput.dailyTargetDossiers)
              ? Math.max(0, Math.min(100000, Math.floor(profileInput.dailyTargetDossiers))) : null,
          };
          const passwordFingerprint = await saltedMutationFingerprint(password, `${actor.id}:${operationId}:user-create`);
          const requestDigest = await digestDataMutationRequest([{
            username: username || null, matricule: matricule || null, fullName,
            email: email || null, role, profile: profileDigest, assignedProjectIds, passwordFingerprint,
          }]);
          const previousReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (previousReceipt) {
            if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }

          const identifiers = [(username || "").toLowerCase(), (matricule || "").toLowerCase(), (email || "").toLowerCase()].filter(Boolean);
          const placeholders = identifiers.map(() => "?").join(", ");
          const collisionSql = "SELECT id FROM users WHERE lower(COALESCE(username, '')) IN (" + placeholders + ") OR lower(COALESCE(matricule, '')) IN (" + placeholders + ") OR lower(COALESCE(email, '')) IN (" + placeholders + ") LIMIT 1";
          const collision = await env.DB.prepare(collisionSql).bind(...identifiers, ...identifiers, ...identifiers).first<{ id: string }>();
          if (collision) return json({ error: "identifier_already_used" }, 409);

          let teamName = "";
          if (teamId) {
            const teamRow = await env.DB.prepare(
              "SELECT payload FROM app_records WHERE collection = 'teams' AND record_id = ? AND owner_user_id IS NULL"
            ).bind(teamId).first<{ payload: string }>();
            if (!teamRow) return json({ error: "invalid_team" }, 400);
            try {
              const teamPayload = JSON.parse(teamRow.payload) as Record<string, unknown>;
              teamName = typeof teamPayload.name === "string" ? teamPayload.name : "";
            } catch {
              return json({ error: "invalid_team" }, 400);
            }
          }
          if (supervisorId) {
            const supervisor = await env.DB.prepare(
              "SELECT id FROM users WHERE id = ? AND account_status = 'actif'"
            ).bind(supervisorId).first<{ id: string }>();
            if (!supervisor) return json({ error: "invalid_supervisor" }, 400);
          }

          const profile = {
            jobTitle: typeof profileInput.jobTitle === "string" ? profileInput.jobTitle.slice(0, 120) : "",
            hireDate: typeof profileInput.hireDate === "string" ? profileInput.hireDate.slice(0, 10) : new Date().toISOString().slice(0, 10),
            site: typeof profileInput.site === "string" && profileInput.site.trim() ? profileInput.site.slice(0, 120) : "Siège",
            teamId,
            supervisorId,
            plannedStart,
            plannedEnd,
            restDays,
            status: "absent",
            dossiersToday: 0,
            presenceSecondsToday: 0,
            productiveSecondsToday: 0,
            pauseSecondsToday: 0,
            ...(typeof profileInput.dailyTargetDossiers === "number" && Number.isFinite(profileInput.dailyTargetDossiers)
              ? { dailyTargetDossiers: Math.max(0, Math.min(100000, Math.floor(profileInput.dailyTargetDossiers))) } : {}),
          };
          const userId = "usr_" + hex(crypto.getRandomValues(new Uint8Array(16)));
          const now = new Date().toISOString();
          const passwordHash = await hashPassword(password);
          const responseBody = { user: {
            ...profile, id: userId, username: username || undefined, matricule: matricule || undefined,
            email: email || undefined, fullName, role, accountStatus: "actif", isPrimaryAdmin: false,
          } };
          const statements = [
            env.DB.prepare(
              "INSERT INTO users (id, username, username_normalized, matricule, matricule_normalized, email, email_normalized, full_name, role, account_status, is_primary_admin, password_hash, profile_json, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'actif', 0, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
            ).bind(userId, username || null, username ? username.toLowerCase() : null, matricule || null,
              matricule ? matricule.toLowerCase() : null, email || null, email || null, fullName, role,
              passwordHash, JSON.stringify(profile), now, now),
            env.DB.prepare(`
              INSERT INTO users (
                id, username, username_normalized, matricule, matricule_normalized,
                email, email_normalized, full_name, role, account_status, is_primary_admin,
                password_hash, profile_json, created_at, updated_at
              )
              SELECT id, username, username_normalized, matricule, matricule_normalized,
                email, email_normalized, full_name, role, account_status, is_primary_admin,
                password_hash, profile_json, created_at, updated_at
              FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
            `).bind(),
          ];
          if (scheduledRole && matricule) {
            const schedule = {
              userId, employeeName: fullName, matricule, teamId, teamName,
              plannedStart, plannedEnd, restDays, isCustom: true,
            };
            statements.push(env.DB.prepare(
              "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'schedules', ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed')) AND (? = '' OR EXISTS (SELECT 1 FROM app_records WHERE collection = 'teams' AND record_id = ? AND owner_user_id IS NULL))"
            ).bind(userId, userId, JSON.stringify(schedule), now, now, actor.id, userId, teamId, teamId));
            statements.push(env.DB.prepare(`
              INSERT INTO users (
                id, username, username_normalized, matricule, matricule_normalized,
                email, email_normalized, full_name, role, account_status, is_primary_admin,
                password_hash, profile_json, created_at, updated_at
              )
              SELECT id, username, username_normalized, matricule, matricule_normalized,
                email, email_normalized, full_name, role, account_status, is_primary_admin,
                password_hash, profile_json, created_at, updated_at
              FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
            `).bind());
          }
          if (assignedProjectIds !== null) {
            const projectRows = await env.DB.prepare(
              "SELECT record_id, payload, updated_at, owner_user_id FROM app_records WHERE collection = 'projects' AND owner_user_id IS NULL"
            ).all<UserProjectAssignmentRow>();
            try {
              const assignmentPlan = buildUserProjectAssignmentStatements(
                env.DB,
                { id: userId, fullName, matricule, teamId },
                assignedProjectIds,
                projectRows.results ?? [],
                actor.id,
                now,
                (projectRows.results ?? []).map(() => "aud_" + hex(crypto.getRandomValues(new Uint8Array(12)))),
              );
              statements.push(...assignmentPlan.statements as unknown as D1Statement[]);
            } catch (error) {
              const code = error instanceof Error ? error.message : "";
              if (code === "INVALID_PROJECT_ASSIGNMENT") return json({ error: "invalid_project_assignments" }, 400);
              throw error;
            }
          }
          statements.push(env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, after_json, created_at) SELECT ?, ?, ?, 'user', ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, "user.create", userId,
            JSON.stringify({ username: username || null, matricule: matricule || null, email: email || null, fullName, role, accountStatus: "actif" }), now, userId));
          statements.push(env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind());

          try {
            const results = await env.DB.batch(statements);
            if (results.some((result) => Boolean(result && typeof result === "object" &&
                "success" in result && (result as { success?: unknown }).success === false))) {
              throw new Error("USER_CREATE_BATCH_FAILED");
            }
          } catch (error) {
            const committedReceipt = await env.DB.prepare(
              "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
            ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
            if (committedReceipt) {
              if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
                return json({ error: "operation_id_conflict" }, 409);
              }
              try {
                const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
                return json({ ...previousResponse, replayed: true });
              } catch {
                return json({ error: "invalid_mutation_receipt" }, 500);
              }
            }
            if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
            const message = error instanceof Error ? error.message : "";
            if (/unique|constraint/i.test(message)) return json({ error: "user_creation_conflict" }, 409);
            throw error;
          }
          const created = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(userId).first<{ id: string }>();
          if (!created) return json({ error: "migration_in_progress" }, 503);
          const createdSchedule = scheduledRole
            ? await env.DB.prepare("SELECT record_id FROM app_records WHERE collection = 'schedules' AND record_id = ? AND owner_user_id = ?")
              .bind(userId, userId).first<{ record_id: string }>()
            : null;
          if (scheduledRole && !createdSchedule) return json({ error: "user_schedule_not_created" }, 500);
          return json(responseBody, 201);
        }
      }

      if (request.method === "POST" && path === "/api/users/update") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (actor.role !== "admin" && actor.role !== "manager") return json({ error: "forbidden" }, 403);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        const userId = typeof body?.userId === "string" ? body.userId : "";
        if (!body || !userId) return json({ error: "invalid_request" }, 400);
        const operationId = body.operationId;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        const password = typeof body.password === "string" ? body.password : "";
        if (password && (password.length < 12 || password.length > 256)) return json({ error: "password_too_short" }, 400);
        const profilePatch = body.profile && typeof body.profile === "object" && !Array.isArray(body.profile)
          ? body.profile as Record<string, unknown> : {};
        let assignedProjectIds: string[] | null = null;
        if (body.assignedProjectIds !== undefined) {
          if (!Array.isArray(body.assignedProjectIds) ||
              body.assignedProjectIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 128)) {
            return json({ error: "invalid_project_assignments" }, 400);
          }
          assignedProjectIds = [...body.assignedProjectIds] as string[];
          if (new Set(assignedProjectIds).size !== assignedProjectIds.length) {
            return json({ error: "duplicate_project_assignment" }, 400);
          }
          assignedProjectIds.sort();
        }
        const passwordFingerprint = password
          ? await saltedMutationFingerprint(password, `${actor.id}:${operationId}:user-update`)
          : null;
        const requestDigest = await digestDataMutationRequest([{
          userId,
          username: typeof body.username === "string" ? body.username.trim() : null,
          matricule: typeof body.matricule === "string" ? body.matricule.trim() : null,
          email: typeof body.email === "string" ? body.email.trim().toLowerCase() : null,
          fullName: typeof body.fullName === "string" ? body.fullName.trim() : null,
          role: typeof body.role === "string" ? body.role : null,
          accountStatus: typeof body.accountStatus === "string" ? body.accountStatus : null,
          profilePatch,
          assignedProjectIds,
          passwordFingerprint,
        }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const target = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first<UserRow>();
        if (!target) return json({ error: "user_not_found" }, 404);
        if (actor.role === "manager" && target.role !== "employee" && target.role !== "supervisor") {
          return json({ error: "forbidden" }, 403);
        }

        const username = body.username === undefined ? (target.username ?? "") : typeof body.username === "string" ? body.username.trim() : "";
        const matricule = body.matricule === undefined ? (target.matricule ?? "") : typeof body.matricule === "string" ? body.matricule.trim() : "";
        const email = body.email === undefined ? (target.email ?? "") : typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const fullName = body.fullName === undefined ? target.full_name : typeof body.fullName === "string" ? body.fullName.trim() : "";
        const role = body.role === undefined ? target.role : typeof body.role === "string" ? body.role : "";
        const accountStatus = body.accountStatus === undefined ? target.account_status : typeof body.accountStatus === "string" ? body.accountStatus : "";
        if (username && !validUsername(username)) return json({ error: "invalid_username" }, 400);
        if (role === "admin" && (typeof username !== "string" || !validUsername(username))) return json({ error: "invalid_username" }, 400);
        if (role !== "admin" && (!matricule || matricule.length > 80 || /\s/.test(matricule))) {
          return json({ error: "invalid_matricule" }, 400);
        }
        if (matricule && (matricule.length > 80 || /\s/.test(matricule))) return json({ error: "invalid_matricule" }, 400);
        if (fullName.length < 2 || fullName.length > 160) return json({ error: "invalid_full_name" }, 400);
        if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return json({ error: "invalid_email" }, 400);
        if (!["admin", "manager", "supervisor", "employee"].includes(role)) return json({ error: "invalid_role" }, 400);
        if (actor.role === "manager" && role !== "employee" && role !== "supervisor") {
          return json({ error: "forbidden" }, 403);
        }
        if (!["actif", "desactive", "archive"].includes(accountStatus)) return json({ error: "invalid_account_status" }, 400);
        if (password && (password.length < 12 || password.length > 256)) return json({ error: "password_too_short" }, 400);
        if (target.is_primary_admin === 1 && (role !== "admin" || accountStatus !== "actif")) {
          return json({ error: "primary_admin_protected" }, 409);
        }

        const identifiers = [(username || "").toLowerCase(), (matricule || "").toLowerCase(), (email || "").toLowerCase()].filter(Boolean);
        const placeholders = identifiers.map(() => "?").join(", ");
        const collisionSql = "SELECT id FROM users WHERE id <> ? AND (lower(COALESCE(username, '')) IN (" + placeholders + ") OR lower(COALESCE(matricule, '')) IN (" + placeholders + ") OR lower(COALESCE(email, '')) IN (" + placeholders + ")) LIMIT 1";
        const collision = await env.DB.prepare(collisionSql).bind(userId, ...identifiers, ...identifiers, ...identifiers).first<{ id: string }>();
        if (collision) return json({ error: "identifier_already_used" }, 409);

        let oldProfile: Record<string, unknown> = {};
        try { oldProfile = JSON.parse(target.profile_json) as Record<string, unknown>; } catch { /* ignore malformed profile */ }
        const allowedProfileKeys = [
          "jobTitle", "hireDate", "site", "teamId", "supervisorId",
          "plannedStart", "plannedEnd", "restDays", "dailyTargetDossiers",
          "status", "dossiersToday", "presenceSecondsToday",
          "productiveSecondsToday", "pauseSecondsToday",
        ];
        if (Object.keys(profilePatch).some((key) => !allowedProfileKeys.includes(key))) {
          return json({ error: "invalid_profile_field" }, 400);
        }
        const profile: Record<string, unknown> = {};
        for (const key of allowedProfileKeys) {
          const value = Object.prototype.hasOwnProperty.call(profilePatch, key) ? profilePatch[key] : oldProfile[key];
          if (value === undefined) continue;
          if (["jobTitle", "site", "teamId", "supervisorId", "hireDate", "plannedStart", "plannedEnd"].includes(key)) {
            if (typeof value !== "string" || value.length > (key === "jobTitle" || key === "site" ? 120 : 80)) {
              return json({ error: "invalid_profile_field" }, 400);
            }
            if ((key === "plannedStart" || key === "plannedEnd") && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
              return json({ error: "invalid_schedule_time" }, 400);
            }
            if (key === "hireDate" && value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
              return json({ error: "invalid_hire_date" }, 400);
            }
            profile[key] = value;
          } else if (key === "restDays") {
            const days = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];
            if (!Array.isArray(value) || value.length > 7 || value.some((day) => typeof day !== "string" || !days.includes(day)) || new Set(value).size !== value.length) {
              return json({ error: "invalid_rest_days" }, 400);
            }
            profile[key] = value;
          } else if (key === "status") {
            if (!["present", "in_treatment", "paused", "in_outing", "absent"].includes(String(value))) {
              return json({ error: "invalid_service_status" }, 400);
            }
            profile[key] = value;
          } else if (key === "dailyTargetDossiers") {
            if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100000) {
              return json({ error: "invalid_daily_target" }, 400);
            }
            profile[key] = Math.floor(value);
          } else {
            if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 2147483647) {
              return json({ error: "invalid_profile_counter" }, 400);
            }
            profile[key] = Math.floor(value);
          }
        }
        const scheduledRole = role === "employee" || role === "supervisor";
        if (assignedProjectIds !== null && !scheduledRole) return json({ error: "invalid_project_assignments" }, 400);
        const teamId = scheduledRole && typeof profile.teamId === "string" ? profile.teamId : "";
        const supervisorId = role === "employee" && typeof profile.supervisorId === "string" ? profile.supervisorId : "";
        const plannedStart = typeof profile.plannedStart === "string" ? profile.plannedStart : "08:00";
        const plannedEnd = typeof profile.plannedEnd === "string" ? profile.plannedEnd : "17:00";
        const restDays = Array.isArray(profile.restDays) ? profile.restDays as string[] : ["Samedi", "Dimanche"];
        profile.teamId = teamId;
        profile.supervisorId = supervisorId;
        profile.plannedStart = plannedStart;
        profile.plannedEnd = plannedEnd;
        profile.restDays = restDays;
        let teamName = "";
        if (scheduledRole && teamId) {
          const teamRow = await env.DB.prepare(
            "SELECT payload FROM app_records WHERE collection = 'teams' AND record_id = ? AND owner_user_id IS NULL"
          ).bind(teamId).first<{ payload: string }>();
          if (!teamRow) return json({ error: "invalid_team" }, 400);
          try {
            const teamPayload = JSON.parse(teamRow.payload) as Record<string, unknown>;
            teamName = typeof teamPayload.name === "string" ? teamPayload.name : "";
          } catch {
            return json({ error: "invalid_team" }, 400);
          }
        }
        if (scheduledRole && supervisorId) {
          const supervisor = await env.DB.prepare(
            "SELECT id FROM users WHERE id = ? AND account_status = 'actif'"
          ).bind(supervisorId).first<{ id: string }>();
          if (!supervisor) return json({ error: "invalid_supervisor" }, 400);
        }
        const previousUpdatedAtMs = Date.parse(target.updated_at);
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousUpdatedAtMs) ? previousUpdatedAtMs + 1 : Date.now(),
        )).toISOString();
        const passwordHash = password ? await hashPassword(password) : target.password_hash;
        const before = { username: target.username, matricule: target.matricule, email: target.email, fullName: target.full_name, role: target.role, accountStatus: target.account_status };
        const after = { username: username || null, matricule: matricule || null, email: email || null, fullName, role, accountStatus };
        const responseBody = { ok: true, user: { ...profile, id: userId, ...after, isPrimaryAdmin: target.is_primary_admin === 1 } };
        const statements: D1Statement[] = [
          env.DB.prepare(
            "UPDATE users SET username = ?, username_normalized = ?, matricule = ?, matricule_normalized = ?, email = ?, email_normalized = ?, full_name = ?, role = ?, account_status = ?, password_hash = ?, profile_json = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(username || null, username ? username.toLowerCase() : null, matricule || null,
            matricule ? matricule.toLowerCase() : null, email || null, email || null, fullName, role,
            accountStatus, passwordHash, JSON.stringify(profile), now, userId, target.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        if (scheduledRole && matricule) {
          const schedule = {
            userId, employeeName: fullName, matricule, teamId, teamName,
            plannedStart, plannedEnd, restDays, isCustom: true,
          };
          statements.push(env.DB.prepare(
            `INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by)
             SELECT 'schedules', ?, ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?)
               AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
               AND (? = '' OR EXISTS (SELECT 1 FROM app_records WHERE collection = 'teams' AND record_id = ? AND owner_user_id IS NULL))
             ON CONFLICT(collection, record_id) DO UPDATE SET
               payload = excluded.payload, updated_at = excluded.updated_at, updated_by = excluded.updated_by
             WHERE app_records.owner_user_id = excluded.owner_user_id
               AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))`
          ).bind(userId, userId, JSON.stringify(schedule), now, now, actor.id, userId, now, teamId, teamId));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind());
        } else {
          statements.push(env.DB.prepare(
            "DELETE FROM app_records WHERE collection = 'schedules' AND record_id = ? AND owner_user_id = ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(userId, userId, userId, now));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users
            WHERE is_primary_admin = 1
              AND EXISTS (SELECT 1 FROM app_records WHERE collection = 'schedules' AND record_id = ?)
            LIMIT 1
          `).bind(userId));
        }
        if (assignedProjectIds !== null) {
          const projectRows = await env.DB.prepare(
            "SELECT record_id, payload, updated_at, owner_user_id FROM app_records WHERE collection = 'projects' AND owner_user_id IS NULL"
          ).all<UserProjectAssignmentRow>();
          try {
            const assignmentPlan = buildUserProjectAssignmentStatements(
              env.DB,
              { id: userId, fullName, matricule, teamId },
              assignedProjectIds,
              projectRows.results ?? [],
              actor.id,
              now,
              (projectRows.results ?? []).map(() => "aud_" + hex(crypto.getRandomValues(new Uint8Array(12)))),
            );
            statements.push(...assignmentPlan.statements as unknown as D1Statement[]);
          } catch (error) {
            const code = error instanceof Error ? error.message : "";
            if (code === "INVALID_PROJECT_ASSIGNMENT") return json({ error: "invalid_project_assignments" }, 400);
            throw error;
          }
        }
        statements.push(env.DB.prepare(
          "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, created_at) SELECT ?, ?, ?, 'user', ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
        ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, password ? "user.update_and_password_reset" : "user.update",
          userId, JSON.stringify(before), JSON.stringify(after), now, userId, now));
        if (password || accountStatus !== "actif") {
          statements.push(env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?)").bind(now, userId, userId, now));
        }
        statements.push(env.DB.prepare(
          "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
        ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now));
        statements.push(env.DB.prepare(`
          INSERT INTO users (
            id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          )
          SELECT id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
        `).bind());
        try {
          await env.DB.batch(statements);
        } catch (error) {
          console.error("USER_UPDATE_FAILED", error);
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "user_update_conflict" }, 409);
          throw error;
        }
        const updated = await env.DB.prepare("SELECT id FROM users WHERE id = ? AND updated_at = ?").bind(userId, now).first<{ id: string }>();
        if (!updated) return json({ error: "migration_in_progress" }, 503);
        if (scheduledRole) {
          const schedule = await env.DB.prepare(
            "SELECT record_id FROM app_records WHERE collection = 'schedules' AND record_id = ? AND owner_user_id = ?"
          ).bind(userId, userId).first<{ record_id: string }>();
          if (!schedule) return json({ error: "user_schedule_not_updated" }, 500);
        } else {
          const schedule = await env.DB.prepare(
            "SELECT record_id FROM app_records WHERE collection = 'schedules' AND record_id = ?"
          ).bind(userId).first<{ record_id: string }>();
          if (schedule) return json({ error: "user_schedule_not_removed" }, 500);
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/users/import") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (actor.role !== "admin" && actor.role !== "manager") return json({ error: "forbidden" }, 403);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const parsed = await readJsonLimited(request, 2_000_000);
        if (!parsed.value) return json({ error: parsed.error ?? "invalid_json" }, parsed.error === "body_too_large" ? 413 : 400);
        const body = parsed.value;
        const operationId = body.operationId;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 10) {
          return json({ error: "invalid_import_rows", maxRowsPerBatch: 10 }, 400);
        }
        const rows = body.rows as ExcelUserImportRow[];
        const requestDigest = await digestDataMutationRequest([rows]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }

        const existingUsersResult = await env.DB.prepare(
          "SELECT matricule, username FROM users"
        ).all<ExistingImportUser>();
        const projectRowsResult = await env.DB.prepare(
          "SELECT record_id, payload, updated_at, owner_user_id FROM app_records WHERE collection = 'projects' AND owner_user_id IS NULL"
        ).all<UserProjectAssignmentRow>();
        const projectRows = projectRowsResult.results ?? [];
        const todayYmd = new Date().toISOString().slice(0, 10);
        const plan = buildExcelUserImportPlan(
          rows,
          existingUsersResult.results ?? [],
          projectRows,
          actor.role as "admin" | "manager",
          todayYmd,
        );
        const usersToCreate = plan.users.map((user) => ({
          ...user,
          id: "usr_" + hex(crypto.getRandomValues(new Uint8Array(16))),
        }));
        const createdAccounts = plan.createdAccounts.map((account, index) => ({
          ...account,
          id: usersToCreate[index].id,
        }));
        const responseBody = {
          createdAccounts,
          rejectedItems: plan.rejectedItems,
          createdCount: createdAccounts.length,
          rejectedCount: plan.rejectedItems.length,
        };
        const now = new Date().toISOString();
        const statements: D1Statement[] = [];
        let projectState = projectRows;

        for (const user of usersToCreate) {
          const passwordHash = await hashPassword(user.provisionalPassword);
          statements.push(env.DB.prepare(
            "INSERT INTO users (id, username, username_normalized, matricule, matricule_normalized, email, email_normalized, full_name, role, account_status, is_primary_admin, password_hash, profile_json, created_at, updated_at) SELECT ?, NULL, NULL, ?, ?, NULL, NULL, ?, ?, 'actif', 0, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(user.id, user.matricule, user.matricule.toLowerCase(), user.fullName, user.role,
            passwordHash, JSON.stringify(user.profile), now, now));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind());

          if (user.schedule) {
            const schedule = { ...user.schedule, userId: user.id };
            statements.push(env.DB.prepare(
              "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'schedules', ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
            ).bind(user.id, user.id, JSON.stringify(schedule), now, now, actor.id, user.id));
            statements.push(env.DB.prepare(`
              INSERT INTO users (
                id, username, username_normalized, matricule, matricule_normalized,
                email, email_normalized, full_name, role, account_status, is_primary_admin,
                password_hash, profile_json, created_at, updated_at
              )
              SELECT id, username, username_normalized, matricule, matricule_normalized,
                email, email_normalized, full_name, role, account_status, is_primary_admin,
                password_hash, profile_json, created_at, updated_at
              FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
            `).bind());
          }

          const assignmentPlan = buildUserProjectAssignmentStatements(
            env.DB,
            { id: user.id, fullName: user.fullName, matricule: user.matricule, teamId: "" },
            user.projectIds,
            projectState,
            actor.id,
            now,
            projectState.map(() => "aud_" + hex(crypto.getRandomValues(new Uint8Array(12)))),
          );
          statements.push(...(assignmentPlan.statements as unknown as D1Statement[]));
          if (assignmentPlan.updatedRows.length) {
            const updatedById = new Map(assignmentPlan.updatedRows.map((row) => [row.record_id, row]));
            projectState = projectState.map((row) => updatedById.get(row.record_id) ?? row);
          }
        }

        if (usersToCreate.length > 0) {
          statements.push(env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, after_json, reason, created_at) VALUES (?, ?, 'user.import_excel', 'users', NULL, ?, ?, ?)"
          ).bind(
            "aud_" + hex(crypto.getRandomValues(new Uint8Array(12))),
            actor.id,
            JSON.stringify({
              createdCount: createdAccounts.length,
              rejectedCount: plan.rejectedItems.length,
              matricules: createdAccounts.map((account) => account.matricule),
            }),
            "Import Excel utilisateurs",
            now,
          ));
        }
        statements.push(env.DB.prepare(
          "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
        ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now));
        statements.push(env.DB.prepare(`
          INSERT INTO users (
            id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          )
          SELECT id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
        `).bind());

        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("USER_IMPORT_BATCH_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "user_import_conflict" }, 409);
          throw error;
        }

        if (usersToCreate.length > 0) {
          const placeholders = usersToCreate.map(() => "?").join(", ");
          const createdRows = await env.DB.prepare(
            "SELECT id FROM users WHERE id IN (" + placeholders + ")"
          ).bind(...usersToCreate.map((user) => user.id)).all<{ id: string }>();
          if ((createdRows.results ?? []).length !== usersToCreate.length) {
            return json({ error: "user_import_verification_failed" }, 500);
          }
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/shift/transition") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        const nextStatus = body.status;
        if (!["present", "in_treatment", "paused", "in_outing", "absent"].includes(String(nextStatus))) {
          return json({ error: "invalid_shift_status" }, 400);
        }
        const requestDigest = await digestDataMutationRequest([{ status: nextStatus }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }

        const shiftRow = await env.DB.prepare(
          "SELECT payload, updated_at FROM app_records WHERE collection = 'shift_states' AND record_id = ? AND owner_user_id = ?"
        ).bind(actor.id, actor.id).first<{ payload: string; updated_at: string }>();
        let currentShift = createEmptyShiftState(actor.id);
        if (shiftRow) {
          try {
            currentShift = parseShiftStatePayload(shiftRow.payload, actor.id);
          } catch {
            return json({ error: "invalid_shift_state" }, 500);
          }
        }

        const previousUserUpdatedAt = Date.parse(actor.updated_at);
        const previousShiftUpdatedAt = shiftRow ? Date.parse(shiftRow.updated_at) : 0;
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousUserUpdatedAt) ? previousUserUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousShiftUpdatedAt) ? previousShiftUpdatedAt + 1 : Date.now(),
        )).toISOString();
        let updatedShift: ShiftStateForTransition;
        try {
          updatedShift = transitionShiftStatus(currentShift, nextStatus as ShiftStateForTransition["serviceStatus"], now);
        } catch (error) {
          const code = error instanceof Error ? error.message : "";
          if (code === "ACTIVE_TIMER_MUST_COMPLETE_FIRST") return json({ error: code }, 409);
          return json({ error: code || "invalid_shift_transition" }, 400);
        }

        let profile: Record<string, unknown>;
        try {
          profile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new Error("INVALID_PROFILE");
        } catch {
          return json({ error: "invalid_user_profile" }, 500);
        }
        const todayYmd = now.slice(0, 10);
        const dailyActivityCount = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM app_records WHERE collection = 'activities' AND owner_user_id = ? AND json_extract(payload, '$.type') = 'traitement' AND substr(json_extract(payload, '$.startedAt'), 1, 10) = ?"
        ).bind(actor.id, todayYmd).first<{ count: number }>();
        const dossiersToday = Number(dailyActivityCount?.count ?? 0);
        const updatedProfile = {
          ...profile,
          status: updatedShift.serviceStatus,
          dossiersToday,
          presenceSecondsToday: updatedShift.presenceSecondsBase,
          productiveSecondsToday: updatedShift.productiveSecondsBase,
          pauseSecondsToday: updatedShift.pauseSecondsBase,
        };
        const responseBody = { shiftState: updatedShift, dossiersToday };
        const expectedShiftUpdatedAt = shiftRow?.updated_at ?? null;
        const statements: D1Statement[] = [
          env.DB.prepare(`
            INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by)
            SELECT 'shift_states', ?, ?, ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?)
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
            ON CONFLICT(collection, record_id) DO UPDATE SET
              payload = excluded.payload, updated_at = excluded.updated_at, updated_by = excluded.updated_by
            WHERE app_records.owner_user_id = excluded.owner_user_id
              AND app_records.updated_at = ?
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
          `).bind(actor.id, actor.id, JSON.stringify(updatedShift), now, now, actor.id,
            actor.id, actor.updated_at, expectedShiftUpdatedAt),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "UPDATE users SET profile_json = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedProfile), now, actor.id, actor.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];

        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("SHIFT_TRANSITION_BATCH_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "shift_state_conflict" }, 409);
          throw error;
        }

        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/shift/start-treatment") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!projectId) return json({ error: "project_required" }, 400);
        const requestDigest = await digestDataMutationRequest([{ action: "start-treatment", projectId }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }

        const projectRow = await env.DB.prepare(
          "SELECT payload FROM app_records WHERE collection = 'projects' AND record_id = ? AND owner_user_id IS NULL"
        ).bind(projectId).first<{ payload: string }>();
        if (!projectRow) return json({ error: "project_not_found" }, 404);
        let project: Record<string, unknown>;
        try {
          project = JSON.parse(projectRow.payload) as Record<string, unknown>;
        } catch {
          return json({ error: "invalid_project_data" }, 500);
        }
        if (project.id !== projectId || project.active !== true) {
          return json({ error: "project_inactive" }, 409);
        }

        let profile: Record<string, unknown>;
        try {
          profile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new Error("INVALID_PROFILE");
        } catch {
          return json({ error: "invalid_user_profile" }, 500);
        }
        const teamId = typeof profile.teamId === "string" ? profile.teamId : "";
        const assignedTeamIdsRaw = project.assignedTeamIds === undefined ? [] : project.assignedTeamIds;
        const addedEmployeeIdsRaw = project.addedEmployeeIds === undefined ? [] : project.addedEmployeeIds;
        const excludedEmployeeIdsRaw = project.excludedEmployeeIds === undefined ? [] : project.excludedEmployeeIds;
        const validStringArray = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string");
        if (!validStringArray(assignedTeamIdsRaw) || !validStringArray(addedEmployeeIdsRaw) ||
            !validStringArray(excludedEmployeeIdsRaw)) return json({ error: "invalid_project_data" }, 500);
        const assignedTeamIds = assignedTeamIdsRaw as string[];
        const addedEmployeeIds = addedEmployeeIdsRaw as string[];
        const excludedEmployeeIds = excludedEmployeeIdsRaw as string[];
        const isAssigned = addedEmployeeIds.includes(actor.id) ||
          Boolean(teamId && assignedTeamIds.includes(teamId) && !excludedEmployeeIds.includes(actor.id));
        if (!isAssigned) return json({ error: "project_not_assigned" }, 403);

        const formVersions = Array.isArray(project.formVersions) ? project.formVersions : [];
        const currentFormVersionId = typeof project.currentFormVersionId === "string"
          ? project.currentFormVersionId : "";
        const formVersion = formVersions.find((item) =>
          item && typeof item === "object" && !Array.isArray(item) &&
          (item as Record<string, unknown>).id === currentFormVersionId
        ) ?? formVersions[formVersions.length - 1];
        if (!formVersion || typeof formVersion !== "object" || Array.isArray(formVersion)) {
          return json({ error: "published_form_required" }, 409);
        }
        const version = formVersion as Record<string, unknown>;
        if (typeof version.id !== "string" || typeof version.versionNumber !== "number" ||
            !Number.isSafeInteger(version.versionNumber) || !Array.isArray(version.fields) ||
            typeof version.publishedAt !== "string" ||
            !Number.isFinite(Date.parse(version.publishedAt)) ||
            new Date(Date.parse(version.publishedAt)).toISOString() !== version.publishedAt) {
          return json({ error: "invalid_published_form" }, 500);
        }
        const activeFields = version.fields
          .filter((field) => field && typeof field === "object" && !Array.isArray(field) &&
            (field as Record<string, unknown>).active === true)
          .sort((a, b) => Number((a as Record<string, unknown>).order ?? 0) -
            Number((b as Record<string, unknown>).order ?? 0));
        const validFormField = (field: unknown) => {
          if (!field || typeof field !== "object" || Array.isArray(field)) return false;
          const value = field as Record<string, unknown>;
          return typeof value.id === "string" && Boolean(value.id.trim()) &&
            typeof value.label === "string" && Boolean(value.label.trim()) &&
            typeof value.type === "string" && typeof value.required === "boolean" &&
            Number.isSafeInteger(value.order) &&
            (value.options === undefined || (Array.isArray(value.options) && value.options.every((option) => typeof option === "string")));
        };
        if (!activeFields.every(validFormField)) return json({ error: "invalid_published_form" }, 500);
        const companiesSnapshot = Array.isArray(project.companies)
          ? project.companies.filter((item) => item && typeof item === "object" && !Array.isArray(item))
          : [];
        const tasksSnapshot = Array.isArray(project.tasks)
          ? project.tasks.filter((item) => item && typeof item === "object" && !Array.isArray(item))
          : [];
        const validProjectItems = (items: unknown[]) => items.every((item) => {
          const value = item as Record<string, unknown>;
          return typeof value.id === "string" && Boolean(value.id) &&
            typeof value.name === "string" && Boolean(value.name);
        });
        if (!validProjectItems(companiesSnapshot) || !validProjectItems(tasksSnapshot)) {
          return json({ error: "invalid_project_data" }, 500);
        }
        if (activeFields.length === 0 && companiesSnapshot.length === 0 && tasksSnapshot.length === 0) {
          return json({ error: "published_form_has_no_active_fields" }, 409);
        }

        const shiftRow = await env.DB.prepare(
          "SELECT payload, updated_at FROM app_records WHERE collection = 'shift_states' AND record_id = ? AND owner_user_id = ?"
        ).bind(actor.id, actor.id).first<{ payload: string; updated_at: string }>();
        let currentShift = createEmptyShiftState(actor.id);
        if (shiftRow) {
          try {
            const parsedShift = JSON.parse(shiftRow.payload) as Record<string, unknown>;
            const validStatuses = ["present", "in_treatment", "paused", "in_outing", "absent"];
            const validNullableTime = (value: unknown) => value === null ||
              (typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value);
            const validCounter = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
            if (parsedShift.userId !== actor.id || !validStatuses.includes(String(parsedShift.serviceStatus)) ||
                !validNullableTime(parsedShift.shiftStartTime) || !validNullableTime(parsedShift.shiftEndTime) ||
                !validNullableTime(parsedShift.presenceAnchorAt) ||
                !validCounter(parsedShift.presenceSecondsBase) ||
                !validCounter(parsedShift.productiveSecondsBase) ||
                !validCounter(parsedShift.pauseSecondsBase) ||
                !validCounter(parsedShift.outingSecondsBase) ||
                (parsedShift.activeTimer !== null && (!parsedShift.activeTimer ||
                  typeof parsedShift.activeTimer !== "object" || Array.isArray(parsedShift.activeTimer)))) {
              return json({ error: "invalid_shift_state" }, 500);
            }
            currentShift = parsedShift as unknown as ShiftStateForTransition;
          } catch {
            return json({ error: "invalid_shift_state" }, 500);
          }
        }
        if (currentShift.activeTimer) return json({ error: "active_timer_already_exists" }, 409);

        const previousUserUpdatedAt = Date.parse(actor.updated_at);
        const previousShiftUpdatedAt = shiftRow ? Date.parse(shiftRow.updated_at) : 0;
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousUserUpdatedAt) ? previousUserUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousShiftUpdatedAt) ? previousShiftUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const nowMs = Date.parse(now);
        const updatedShift: ShiftStateForTransition = {
          ...currentShift,
          serviceStatus: "in_treatment",
          shiftStartTime: currentShift.shiftStartTime ?? now,
          shiftEndTime: null,
          presenceSecondsBase: computeLivePresenceSeconds(currentShift, nowMs),
          presenceAnchorAt: now,
          activeTimer: {
            id: "act_" + hex(crypto.getRandomValues(new Uint8Array(16))),
            type: "traitement",
            startedAt: now,
            projectId,
            projectName: typeof project.name === "string" ? project.name : "",
            formVersionId: version.id,
            formVersionNumber: version.versionNumber,
            formFieldsSnapshot: activeFields,
            projectCompaniesSnapshot: companiesSnapshot,
            projectTasksSnapshot: tasksSnapshot,
            customResponses: {},
            taskId: "",
            taskTitle: "",
            companyId: "",
            clientName: "",
            dossierRef: "",
            notes: "",
          },
        };
        const todayYmd = now.slice(0, 10);
        const dailyActivityCount = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM app_records WHERE collection = 'activities' AND owner_user_id = ? AND json_extract(payload, '$.type') = 'traitement' AND substr(json_extract(payload, '$.startedAt'), 1, 10) = ?"
        ).bind(actor.id, todayYmd).first<{ count: number }>();
        const dossiersToday = Number(dailyActivityCount?.count ?? 0);
        const updatedProfile = {
          ...profile,
          status: "in_treatment",
          dossiersToday,
          presenceSecondsToday: updatedShift.presenceSecondsBase,
          productiveSecondsToday: updatedShift.productiveSecondsBase,
          pauseSecondsToday: updatedShift.pauseSecondsBase,
        };
        const responseBody = { shiftState: updatedShift, dossiersToday };
        const expectedShiftUpdatedAt = shiftRow?.updated_at ?? null;
        const statements: D1Statement[] = [
          env.DB.prepare(`
            INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by)
            SELECT 'shift_states', ?, ?, ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?)
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
            ON CONFLICT(collection, record_id) DO UPDATE SET
              payload = excluded.payload, updated_at = excluded.updated_at, updated_by = excluded.updated_by
            WHERE app_records.owner_user_id = excluded.owner_user_id
              AND app_records.updated_at = ?
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
          `).bind(actor.id, actor.id, JSON.stringify(updatedShift), now, now, actor.id,
            actor.id, actor.updated_at, expectedShiftUpdatedAt),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "UPDATE users SET profile_json = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedProfile), now, actor.id, actor.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];

        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("START_TREATMENT_BATCH_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "shift_state_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/shift/start-pause") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const slot = body.slot;
        const validSlots = ["pause_matin", "pause_apres_midi", "pause_dejeuner"];
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!validSlots.includes(String(slot))) return json({ error: "invalid_pause_slot" }, 400);
        const requestDigest = await digestDataMutationRequest([{ action: "start-pause", slot }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }

        const shiftRow = await env.DB.prepare(
          "SELECT payload, updated_at FROM app_records WHERE collection = 'shift_states' AND record_id = ? AND owner_user_id = ?"
        ).bind(actor.id, actor.id).first<{ payload: string; updated_at: string }>();
        let currentShift = createEmptyShiftState(actor.id);
        if (shiftRow) {
          try {
            currentShift = parseShiftStatePayload(shiftRow.payload, actor.id);
          } catch {
            return json({ error: "invalid_shift_state" }, 500);
          }
        }
        if (currentShift.activeTimer) return json({ error: "active_timer_already_exists" }, 409);

        const configRow = await env.DB.prepare(
          "SELECT payload FROM app_records WHERE collection = 'admin_config' AND record_id = '__global__' AND owner_user_id IS NULL"
        ).first<{ payload: string }>();
        let config: Record<string, unknown> = {
          lunchBreakMinutes: 60,
          morningBreakMinutes: 20,
          afternoonBreakMinutes: 20,
        };
        if (configRow) {
          try {
            const parsedConfig = JSON.parse(configRow.payload) as Record<string, unknown>;
            if (!parsedConfig || typeof parsedConfig !== "object" || Array.isArray(parsedConfig)) {
              return json({ error: "invalid_admin_config" }, 500);
            }
            config = { ...config, ...parsedConfig };
          } catch {
            return json({ error: "invalid_admin_config" }, 500);
          }
        }
        const allowedDurationMinutes = slot === "pause_matin"
          ? config.morningBreakMinutes
          : slot === "pause_apres_midi"
          ? config.afternoonBreakMinutes
          : config.lunchBreakMinutes;
        if (!Number.isSafeInteger(allowedDurationMinutes) ||
            Number(allowedDurationMinutes) < 0 || Number(allowedDurationMinutes) > 240) {
          return json({ error: "invalid_pause_configuration" }, 500);
        }
        const labels: Record<string, string> = {
          pause_matin: "Pause 1 — Matin",
          pause_apres_midi: "Pause 2 — Après-midi",
          pause_dejeuner: "Pause déjeuner",
        };
        const previousUserUpdatedAt = Date.parse(actor.updated_at);
        const previousShiftUpdatedAt = shiftRow ? Date.parse(shiftRow.updated_at) : 0;
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousUserUpdatedAt) ? previousUserUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousShiftUpdatedAt) ? previousShiftUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const todayYmd = now.slice(0, 10);
        const usedPause = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM app_records WHERE collection = 'activities' AND owner_user_id = ? AND json_extract(payload, '$.type') = 'pause' AND json_extract(payload, '$.pauseSlot') = ? AND substr(json_extract(payload, '$.startedAt'), 1, 10) = ?"
        ).bind(actor.id, slot, todayYmd).first<{ count: number }>();
        if (Number(usedPause?.count ?? 0) > 0) return json({ error: "pause_slot_already_used" }, 409);

        const nowMs = Date.parse(now);
        const updatedShift: ShiftStateForTransition = {
          ...currentShift,
          serviceStatus: "paused",
          shiftStartTime: currentShift.shiftStartTime ?? now,
          shiftEndTime: null,
          presenceSecondsBase: computeLivePresenceSeconds(currentShift, nowMs),
          presenceAnchorAt: null,
          activeTimer: {
            id: "act_" + hex(crypto.getRandomValues(new Uint8Array(16))),
            type: "pause",
            startedAt: now,
            taskTitle: labels[slot as string],
            clientName: "Interne",
            dossierRef: String(slot).toUpperCase(),
            notes: "",
            pauseSlot: slot,
            allowedDurationMinutes: Number(allowedDurationMinutes),
          },
        };
        let profile: Record<string, unknown>;
        try {
          profile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new Error("INVALID_PROFILE");
        } catch {
          return json({ error: "invalid_user_profile" }, 500);
        }
        const dailyActivityCount = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM app_records WHERE collection = 'activities' AND owner_user_id = ? AND json_extract(payload, '$.type') = 'traitement' AND substr(json_extract(payload, '$.startedAt'), 1, 10) = ?"
        ).bind(actor.id, todayYmd).first<{ count: number }>();
        const dossiersToday = Number(dailyActivityCount?.count ?? 0);
        const updatedProfile = {
          ...profile,
          status: "paused",
          dossiersToday,
          presenceSecondsToday: updatedShift.presenceSecondsBase,
          productiveSecondsToday: updatedShift.productiveSecondsBase,
          pauseSecondsToday: updatedShift.pauseSecondsBase,
        };
        const responseBody = { shiftState: updatedShift, dossiersToday };
        const expectedShiftUpdatedAt = shiftRow?.updated_at ?? null;
        const statements: D1Statement[] = [
          env.DB.prepare(`
            INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by)
            SELECT 'shift_states', ?, ?, ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?)
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
            ON CONFLICT(collection, record_id) DO UPDATE SET
              payload = excluded.payload, updated_at = excluded.updated_at, updated_by = excluded.updated_by
            WHERE app_records.owner_user_id = excluded.owner_user_id
              AND app_records.updated_at = ?
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
          `).bind(actor.id, actor.id, JSON.stringify(updatedShift), now, now, actor.id,
            actor.id, actor.updated_at, expectedShiftUpdatedAt),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "UPDATE users SET profile_json = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedProfile), now, actor.id, actor.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("START_PAUSE_BATCH_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "shift_state_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/shift/start-outing") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const reason = body.reason;
        const authorizationRequestId = typeof body.authorizationRequestId === "string"
          ? body.authorizationRequestId.trim() : "";
        const outingConfig: Record<string, { label: string; requiresAuthorization: boolean }> = {
          sortie_medecin: { label: "Sortie médecin", requiresAuthorization: true },
          sortie_personnelle: { label: "Sortie personnelle", requiresAuthorization: true },
          reunion: { label: "Réunion", requiresAuthorization: false },
          probleme_connexion: { label: "Problème de connexion", requiresAuthorization: false },
          probleme_technique: { label: "Problème technique", requiresAuthorization: false },
          autre: { label: "Autre", requiresAuthorization: false },
        };
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (typeof reason !== "string" || !outingConfig[reason]) return json({ error: "invalid_outing_reason" }, 400);
        const requestDigest = await digestDataMutationRequest([{
          action: "start-outing", reason, authorizationRequestId: authorizationRequestId || null,
        }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }

        let authorizationRequest: Record<string, unknown> | null = null;
        if (authorizationRequestId) {
          const requestRow = await env.DB.prepare(
            "SELECT payload FROM app_records WHERE collection = 'outing_requests' AND record_id = ? AND owner_user_id = ?"
          ).bind(authorizationRequestId, actor.id).first<{ payload: string }>();
          if (!requestRow) return json({ error: "outing_request_not_found" }, 404);
          try {
            authorizationRequest = JSON.parse(requestRow.payload) as Record<string, unknown>;
          } catch {
            return json({ error: "invalid_outing_request" }, 500);
          }
          if (!authorizationRequest || authorizationRequest.userId !== actor.id ||
              authorizationRequest.reason !== reason ||
              !["en_attente", "approuvee", "refusee"].includes(String(authorizationRequest.status))) {
            return json({ error: "invalid_outing_request" }, 409);
          }
          if (authorizationRequest.status === "refusee") return json({ error: "outing_authorization_refused" }, 409);
        }

        const shiftRow = await env.DB.prepare(
          "SELECT payload, updated_at FROM app_records WHERE collection = 'shift_states' AND record_id = ? AND owner_user_id = ?"
        ).bind(actor.id, actor.id).first<{ payload: string; updated_at: string }>();
        let currentShift = createEmptyShiftState(actor.id);
        if (shiftRow) {
          try {
            currentShift = parseShiftStatePayload(shiftRow.payload, actor.id);
          } catch {
            return json({ error: "invalid_shift_state" }, 500);
          }
        }
        if (currentShift.activeTimer) return json({ error: "active_timer_already_exists" }, 409);

        const previousUserUpdatedAt = Date.parse(actor.updated_at);
        const previousShiftUpdatedAt = shiftRow ? Date.parse(shiftRow.updated_at) : 0;
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousUserUpdatedAt) ? previousUserUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousShiftUpdatedAt) ? previousShiftUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const nowMs = Date.parse(now);
        const config = outingConfig[reason];
        const authorizationStatus = config.requiresAuthorization
          ? (authorizationRequest?.status as "en_attente" | "approuvee" | "refusee" | undefined) ?? "en_attente"
          : "non_requise";
        const updatedShift: ShiftStateForTransition = {
          ...currentShift,
          serviceStatus: "in_outing",
          shiftStartTime: currentShift.shiftStartTime ?? now,
          shiftEndTime: null,
          presenceSecondsBase: computeLivePresenceSeconds(currentShift, nowMs),
          presenceAnchorAt: now,
          activeTimer: {
            id: "act_" + hex(crypto.getRandomValues(new Uint8Array(16))),
            type: "sortie",
            startedAt: now,
            taskTitle: config.label,
            clientName: "Interne",
            dossierRef: `SORTIE-${reason.toUpperCase()}`,
            notes: "",
            outingReason: reason,
            customReason: "",
            authorizationStatus,
            ...(authorizationRequestId ? { authorizationRequestId } : {}),
          },
        };
        let profile: Record<string, unknown>;
        try {
          profile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new Error("INVALID_PROFILE");
        } catch {
          return json({ error: "invalid_user_profile" }, 500);
        }
        const todayYmd = now.slice(0, 10);
        const dailyActivityCount = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM app_records WHERE collection = 'activities' AND owner_user_id = ? AND json_extract(payload, '$.type') = 'traitement' AND substr(json_extract(payload, '$.startedAt'), 1, 10) = ?"
        ).bind(actor.id, todayYmd).first<{ count: number }>();
        const dossiersToday = Number(dailyActivityCount?.count ?? 0);
        const updatedProfile = {
          ...profile,
          status: "in_outing",
          dossiersToday,
          presenceSecondsToday: updatedShift.presenceSecondsBase,
          productiveSecondsToday: updatedShift.productiveSecondsBase,
          pauseSecondsToday: updatedShift.pauseSecondsBase,
        };
        const responseBody = { shiftState: updatedShift, dossiersToday };
        const expectedShiftUpdatedAt = shiftRow?.updated_at ?? null;
        const statements: D1Statement[] = [
          env.DB.prepare(`
            INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by)
            SELECT 'shift_states', ?, ?, ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?)
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
            ON CONFLICT(collection, record_id) DO UPDATE SET
              payload = excluded.payload, updated_at = excluded.updated_at, updated_by = excluded.updated_by
            WHERE app_records.owner_user_id = excluded.owner_user_id
              AND app_records.updated_at = ?
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
          `).bind(actor.id, actor.id, JSON.stringify(updatedShift), now, now, actor.id,
            actor.id, actor.updated_at, expectedShiftUpdatedAt),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "UPDATE users SET profile_json = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedProfile), now, actor.id, actor.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("START_OUTING_BATCH_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "shift_state_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/shift/update-active") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const patch = body.patch;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!patch || typeof patch !== "object" || Array.isArray(patch)) return json({ error: "invalid_timer_patch" }, 400);
        const requestDigest = await digestDataMutationRequest([{ action: "update-active-timer", patch }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const shiftRow = await env.DB.prepare(
          "SELECT payload, updated_at FROM app_records WHERE collection = 'shift_states' AND record_id = ? AND owner_user_id = ?"
        ).bind(actor.id, actor.id).first<{ payload: string; updated_at: string }>();
        if (!shiftRow) return json({ error: "active_timer_not_found" }, 409);
        let currentShift: ShiftStateForTransition;
        try {
          currentShift = parseShiftStatePayload(shiftRow.payload, actor.id);
        } catch {
          return json({ error: "invalid_shift_state" }, 500);
        }
        let updatedShift: ShiftStateForTransition;
        try {
          updatedShift = applyActiveTimerPatch(currentShift, patch as Record<string, unknown>);
        } catch (error) {
          const code = error instanceof Error ? error.message : "";
          return json({ error: code || "invalid_timer_patch" }, 400);
        }
        const previousUserUpdatedAt = Date.parse(actor.updated_at);
        const previousShiftUpdatedAt = Date.parse(shiftRow.updated_at);
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousUserUpdatedAt) ? previousUserUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousShiftUpdatedAt) ? previousShiftUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const responseBody = { shiftState: updatedShift };
        const statements: D1Statement[] = [
          env.DB.prepare(`
            INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by)
            SELECT 'shift_states', ?, ?, ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?)
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
            ON CONFLICT(collection, record_id) DO UPDATE SET
              payload = excluded.payload, updated_at = excluded.updated_at, updated_by = excluded.updated_by
            WHERE app_records.owner_user_id = excluded.owner_user_id
              AND app_records.updated_at = ?
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
          `).bind(actor.id, actor.id, JSON.stringify(updatedShift), now, now, actor.id,
            actor.id, actor.updated_at, shiftRow.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("UPDATE_ACTIVE_TIMER_BATCH_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "shift_state_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/shift/complete") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        const requestDigest = await digestDataMutationRequest([{ action: "complete-active-timer" }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }

        const shiftRow = await env.DB.prepare(
          "SELECT payload, updated_at FROM app_records WHERE collection = 'shift_states' AND record_id = ? AND owner_user_id = ?"
        ).bind(actor.id, actor.id).first<{ payload: string; updated_at: string }>();
        if (!shiftRow) return json({ error: "active_timer_not_found" }, 409);
        let currentShift: ShiftStateForTransition;
        try {
          currentShift = parseShiftStatePayload(shiftRow.payload, actor.id);
        } catch {
          return json({ error: "invalid_shift_state" }, 500);
        }
        if (!currentShift.activeTimer) return json({ error: "active_timer_not_found" }, 409);

        let profile: Record<string, unknown>;
        try {
          profile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new Error("INVALID_PROFILE");
        } catch {
          return json({ error: "invalid_user_profile" }, 500);
        }
        const previousUserUpdatedAt = Date.parse(actor.updated_at);
        const previousShiftUpdatedAt = Date.parse(shiftRow.updated_at);
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousUserUpdatedAt) ? previousUserUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousShiftUpdatedAt) ? previousShiftUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const todayYmd = now.slice(0, 10);
        const dailyActivityCount = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM app_records WHERE collection = 'activities' AND owner_user_id = ? AND json_extract(payload, '$.type') = 'traitement' AND substr(json_extract(payload, '$.startedAt'), 1, 10) = ?"
        ).bind(actor.id, todayYmd).first<{ count: number }>();
        let completionPlan;
        try {
          const qualityRecordId = currentShift.activeTimer.type === "traitement"
            ? "qc_" + hex(crypto.getRandomValues(new Uint8Array(16))) : "qc_unused";
          completionPlan = completeActiveShiftTimer(
            currentShift,
            { id: actor.id, fullName: actor.full_name, profile },
            now,
            Number(dailyActivityCount?.count ?? 0),
            qualityRecordId,
          );
        } catch (error) {
          const code = error instanceof Error ? error.message : "";
          return json({ error: code || "invalid_timer_completion" }, 400);
        }

        const updatedProfile = {
          ...profile,
          status: "present",
          dossiersToday: completionPlan.dossiersToday,
          presenceSecondsToday: completionPlan.shiftState.presenceSecondsBase,
          productiveSecondsToday: completionPlan.shiftState.productiveSecondsBase,
          pauseSecondsToday: completionPlan.shiftState.pauseSecondsBase,
        };
        const responseBody = {
          activity: completionPlan.activity,
          qualityRecord: completionPlan.qualityRecord,
          shiftState: completionPlan.shiftState,
          dossiersToday: completionPlan.dossiersToday,
        };
        const statements: D1Statement[] = [
          env.DB.prepare(
            "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'activities', ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(String(completionPlan.activity.id), actor.id, JSON.stringify(completionPlan.activity),
            now, now, actor.id, actor.id, actor.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        if (completionPlan.qualityRecord) {
          statements.push(env.DB.prepare(
            "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'quality_records', ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(String(completionPlan.qualityRecord.id), actor.id, JSON.stringify(completionPlan.qualityRecord),
            now, now, actor.id, actor.id, actor.updated_at));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind());
        }
        statements.push(
          env.DB.prepare(`
            INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by)
            SELECT 'shift_states', ?, ?, ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?)
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
            ON CONFLICT(collection, record_id) DO UPDATE SET
              payload = excluded.payload, updated_at = excluded.updated_at, updated_by = excluded.updated_by
            WHERE app_records.owner_user_id = excluded.owner_user_id
              AND app_records.updated_at = ?
              AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))
          `).bind(actor.id, actor.id, JSON.stringify(completionPlan.shiftState), now, now, actor.id,
            actor.id, actor.updated_at, shiftRow.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "UPDATE users SET profile_json = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedProfile), now, actor.id, actor.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        );

        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("SHIFT_COMPLETION_BATCH_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "timer_completion_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/outing-requests") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const parsed = await readJsonLimited(request, 100_000);
        if (!parsed.value) return json({ error: parsed.error ?? "invalid_json" }, parsed.error === "body_too_large" ? 413 : 400);
        const body = parsed.value;
        const operationId = body.operationId;
        const reason = body.reason;
        const details = typeof body.details === "string" ? body.details.trim() : "";
        const plannedWindow = typeof body.plannedWindow === "string" ? body.plannedWindow.trim() : "";
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (reason !== "sortie_medecin" && reason !== "sortie_personnelle") {
          return json({ error: "invalid_outing_request_reason" }, 400);
        }
        if (details.length > 1000 || plannedWindow.length > 200) return json({ error: "invalid_outing_request_details" }, 400);
        const normalizedWindow = plannedWindow || "Immédiat";
        const requestDigest = await digestDataMutationRequest([{ reason, details, plannedWindow: normalizedWindow }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        let profile: Record<string, unknown>;
        try {
          profile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new Error("INVALID_PROFILE");
        } catch {
          return json({ error: "invalid_user_profile" }, 500);
        }
        const now = new Date(Math.max(Date.now(), Date.parse(actor.updated_at) + 1)).toISOString();
        const outingRequest = {
          id: "auth_" + hex(crypto.getRandomValues(new Uint8Array(16))),
          userId: actor.id,
          employeeName: actor.full_name,
          teamId: typeof profile.teamId === "string" ? profile.teamId : "",
          reason,
          details,
          requestedAt: now,
          plannedWindow: normalizedWindow,
          status: "en_attente",
        };
        const responseBody = { request: outingRequest };
        const statements: D1Statement[] = [
          env.DB.prepare(
            "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'outing_requests', ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(outingRequest.id, actor.id, JSON.stringify(outingRequest), now, now, actor.id, actor.id, actor.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, after_json, reason, created_at) VALUES (?, ?, 'outing_request.create', 'outing_request', ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id,
            outingRequest.id, JSON.stringify(outingRequest), "Demande d'autorisation de sortie", now),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("OUTING_REQUEST_CREATE_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "outing_request_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/outing-requests/review") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
        const decision = body.decision;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!requestId || (decision !== "approuvee" && decision !== "refusee")) {
          return json({ error: "invalid_outing_review" }, 400);
        }
        const requestDigest = await digestDataMutationRequest([{ requestId, decision }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }

        const permissionRows = await env.DB.prepare(
          "SELECT permission, enabled FROM supervisor_permissions"
        ).all<{ permission: string; enabled: number }>();
        const permissions = resolveEffectivePermissions(
          actor.role as "admin" | "manager" | "supervisor" | "employee",
          permissionRows.results ?? [],
        );
        if (!permissions.includes("approve:outings")) return json({ error: "forbidden" }, 403);
        const outingRow = await env.DB.prepare(
          "SELECT payload, updated_at, owner_user_id FROM app_records WHERE collection = 'outing_requests' AND record_id = ?"
        ).bind(requestId).first<{ payload: string; updated_at: string; owner_user_id: string | null }>();
        if (!outingRow || !outingRow.owner_user_id) return json({ error: "outing_request_not_found" }, 404);
        let outingRequest: Record<string, unknown>;
        try {
          outingRequest = JSON.parse(outingRow.payload) as Record<string, unknown>;
        } catch {
          return json({ error: "invalid_outing_request" }, 500);
        }
        if (!outingRequest || outingRequest.id !== requestId || outingRequest.userId !== outingRow.owner_user_id ||
            !["sortie_medecin", "sortie_personnelle"].includes(String(outingRequest.reason)) ||
            outingRequest.status !== "en_attente") {
          return json({ error: "outing_request_not_pending" }, 409);
        }
        if (actor.role === "supervisor") {
          let actorProfile: Record<string, unknown>;
          try {
            actorProfile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          } catch {
            return json({ error: "invalid_user_profile" }, 500);
          }
          const targetUser = await env.DB.prepare(
            "SELECT profile_json FROM users WHERE id = ?"
          ).bind(outingRow.owner_user_id).first<{ profile_json: string }>();
          if (!targetUser) return json({ error: "outing_request_not_found" }, 404);
          let targetProfile: Record<string, unknown>;
          try {
            targetProfile = JSON.parse(targetUser.profile_json) as Record<string, unknown>;
          } catch {
            return json({ error: "invalid_target_profile" }, 500);
          }
          const actorTeamId = typeof actorProfile.teamId === "string" ? actorProfile.teamId : "";
          const targetTeamId = typeof targetProfile.teamId === "string" ? targetProfile.teamId : "";
          if (!actorTeamId || actorTeamId !== targetTeamId) return json({ error: "forbidden" }, 403);
        }

        const previousUpdatedAt = Date.parse(outingRow.updated_at);
        const now = new Date(Math.max(Date.now(), Number.isFinite(previousUpdatedAt) ? previousUpdatedAt + 1 : Date.now())).toISOString();
        const updatedRequest = {
          ...outingRequest,
          status: decision,
          reviewedBy: actor.full_name,
          reviewedAt: now,
        };
        const responseBody = { request: updatedRequest };
        const statements: D1Statement[] = [
          env.DB.prepare(
            "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = 'outing_requests' AND record_id = ? AND owner_user_id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedRequest), now, actor.id, requestId, outingRow.owner_user_id, outingRow.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, 'outing_request.review', 'outing_request', ?, ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, requestId,
            JSON.stringify(outingRequest), JSON.stringify(updatedRequest), decision, now),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("OUTING_REQUEST_REVIEW_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "outing_review_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/leaves") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const parsed = await readJsonLimited(request, 100_000);
        if (!parsed.value) return json({ error: parsed.error ?? "invalid_json" }, parsed.error === "body_too_large" ? 413 : 400);
        const body = parsed.value;
        const operationId = body.operationId;
        const employeeId = typeof body.employeeId === "string" ? body.employeeId.trim() : "";
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!employeeId) return json({ error: "employee_required" }, 400);
        if (body.status !== undefined && !["en_attente", "valide", "refuse"].includes(String(body.status))) {
          return json({ error: "invalid_leave_status" }, 400);
        }
        const requestDigest = await digestDataMutationRequest([{
          employeeId,
          startDate: body.startDate ?? null,
          endDate: body.endDate ?? null,
          startTime: body.startTime ?? null,
          endTime: body.endTime ?? null,
          motif: body.motif ?? "",
          status: body.status ?? "en_attente",
        }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }

        const permissionRows = await env.DB.prepare(
          "SELECT permission, enabled FROM supervisor_permissions"
        ).all<{ permission: string; enabled: number }>();
        const permissions = resolveEffectivePermissions(
          actor.role as "admin" | "manager" | "supervisor" | "employee",
          permissionRows.results ?? [],
        );
        if (!permissions.includes("manage:leaves")) return json({ error: "forbidden" }, 403);

        const targetRow = await env.DB.prepare(
          "SELECT id, role, matricule, full_name, profile_json FROM users WHERE id = ? AND account_status = 'actif'"
        ).bind(employeeId).first<{
          id: string; role: string; matricule: string | null; full_name: string; profile_json: string;
        }>();
        if (!targetRow) return json({ error: "employee_not_found" }, 404);
        let actorProfile: Record<string, unknown>;
        let targetProfile: Record<string, unknown>;
        try {
          actorProfile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          targetProfile = JSON.parse(targetRow.profile_json) as Record<string, unknown>;
          if (!actorProfile || typeof actorProfile !== "object" || Array.isArray(actorProfile) ||
              !targetProfile || typeof targetProfile !== "object" || Array.isArray(targetProfile)) throw new Error("INVALID_PROFILE");
        } catch {
          return json({ error: "invalid_user_profile" }, 500);
        }
        const actorScope: LeaveAccountScope = {
          id: actor.id,
          role: actor.role as LeaveAccountScope["role"],
          matricule: actor.matricule,
          fullName: actor.full_name,
          profile: actorProfile,
        };
        const targetScope: LeaveAccountScope = {
          id: targetRow.id,
          role: targetRow.role as LeaveAccountScope["role"],
          matricule: targetRow.matricule,
          fullName: targetRow.full_name,
          profile: targetProfile,
        };
        let allAccounts: LeaveAccountScope[] = [targetScope];
        let teams: LeaveTeamScope[] = [];
        if (actor.role === "supervisor") {
          const accountRows = await env.DB.prepare(
            "SELECT id, role, matricule, full_name, profile_json FROM users WHERE account_status = 'actif'"
          ).all<{ id: string; role: string; matricule: string | null; full_name: string; profile_json: string }>();
          allAccounts = (accountRows.results ?? []).map((row) => {
            let profile: Record<string, unknown> = {};
            try { profile = JSON.parse(row.profile_json) as Record<string, unknown>; } catch { /* empty scope */ }
            return {
              id: row.id, role: row.role as LeaveAccountScope["role"], matricule: row.matricule,
              fullName: row.full_name, profile,
            };
          });
          const teamRows = await env.DB.prepare(
            "SELECT payload FROM app_records WHERE collection = 'teams' AND owner_user_id IS NULL"
          ).all<{ payload: string }>();
          teams = (teamRows.results ?? []).flatMap((row) => {
            try {
              const team = JSON.parse(row.payload) as Record<string, unknown>;
              return typeof team.id === "string"
                ? [{ id: team.id, supervisorId: typeof team.supervisorId === "string" ? team.supervisorId : null }]
                : [];
            } catch { return []; }
          });
        }
        if (!canManageLeaveTarget(actorScope, targetScope, allAccounts, teams, permissions.includes("manage:leaves"))) {
          return json({ error: "forbidden" }, 403);
        }

        let period;
        try {
          period = normalizeLeavePeriod({
            startDate: body.startDate, endDate: body.endDate,
            startTime: body.startTime, endTime: body.endTime,
            motif: body.motif, status: body.status,
          });
        } catch (error) {
          return json({ error: error instanceof Error ? error.message : "invalid_leave_period" }, 400);
        }
        if (period.status === "valide") {
          const leaveRows = await env.DB.prepare(
            "SELECT payload FROM app_records WHERE collection = 'leaves' AND owner_user_id = ?"
          ).bind(employeeId).all<{ payload: string }>();
          let existingLeaves: LeaveRecordShape[];
          try {
            existingLeaves = (leaveRows.results ?? []).map((row) => JSON.parse(row.payload) as LeaveRecordShape);
          } catch {
            return json({ error: "invalid_existing_leave_data" }, 500);
          }
          if (hasApprovedLeaveConflict(existingLeaves, employeeId, period)) {
            return json({ error: "leave_period_conflict" }, 409);
          }
        }

        const previousUserUpdatedAt = Date.parse(actor.updated_at);
        const now = new Date(Math.max(Date.now(), Number.isFinite(previousUserUpdatedAt) ? previousUserUpdatedAt + 1 : Date.now())).toISOString();
        const leave = buildCreatedLeaveRecord(
          actorScope, targetScope, period, now,
          "lv_" + hex(crypto.getRandomValues(new Uint8Array(16))),
          "lvt_" + hex(crypto.getRandomValues(new Uint8Array(12))),
        );
        const responseBody = { leave };
        const statements: D1Statement[] = [
          env.DB.prepare(
            "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'leaves', ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(leave.id, employeeId, JSON.stringify(leave), now, now, actor.id, actor.id, actor.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, after_json, reason, created_at) VALUES (?, ?, 'leave.create', 'leave', ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id,
            leave.id, JSON.stringify(leave), "Création d'une demande de congé", now),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("LEAVE_CREATE_FAILED");
          }
        } catch (error) {
          console.error("LEAVE_CREATE_FAILED", error);
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "leave_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/leaves/update") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const leaveId = typeof body.leaveId === "string" ? body.leaveId.trim() : "";
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!leaveId) return json({ error: "leave_required" }, 400);
        if (body.status !== undefined && !["en_attente", "valide", "refuse"].includes(String(body.status))) {
          return json({ error: "invalid_leave_status" }, 400);
        }
        const requestDigest = await digestDataMutationRequest([{
          leaveId,
          startDate: body.startDate ?? null,
          endDate: body.endDate ?? null,
          startTime: body.startTime ?? null,
          endTime: body.endTime ?? null,
          motif: body.motif === undefined ? null : body.motif,
          status: body.status ?? null,
        }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const permissionRows = await env.DB.prepare(
          "SELECT permission, enabled FROM supervisor_permissions"
        ).all<{ permission: string; enabled: number }>();
        const permissions = resolveEffectivePermissions(
          actor.role as "admin" | "manager" | "supervisor" | "employee",
          permissionRows.results ?? [],
        );
        if (!permissions.includes("manage:leaves")) return json({ error: "forbidden" }, 403);

        const leaveRow = await env.DB.prepare(
          "SELECT payload, updated_at, owner_user_id FROM app_records WHERE collection = 'leaves' AND record_id = ?"
        ).bind(leaveId).first<{ payload: string; updated_at: string; owner_user_id: string | null }>();
        if (!leaveRow || !leaveRow.owner_user_id) return json({ error: "leave_not_found" }, 404);
        let existing: LeaveRecordShape;
        try {
          existing = JSON.parse(leaveRow.payload) as LeaveRecordShape;
        } catch {
          return json({ error: "invalid_leave_data" }, 500);
        }
        if (!existing || existing.id !== leaveId || existing.employeeId !== leaveRow.owner_user_id ||
            !["en_attente", "valide", "refuse"].includes(String(existing.status))) {
          return json({ error: "invalid_leave_data" }, 500);
        }
        const targetRow = await env.DB.prepare(
          "SELECT id, role, matricule, full_name, profile_json FROM users WHERE id = ? AND account_status = 'actif'"
        ).bind(leaveRow.owner_user_id).first<{
          id: string; role: string; matricule: string | null; full_name: string; profile_json: string;
        }>();
        if (!targetRow) return json({ error: "employee_not_found" }, 404);
        let actorProfile: Record<string, unknown>;
        let targetProfile: Record<string, unknown>;
        try {
          actorProfile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          targetProfile = JSON.parse(targetRow.profile_json) as Record<string, unknown>;
          if (!actorProfile || typeof actorProfile !== "object" || Array.isArray(actorProfile) ||
              !targetProfile || typeof targetProfile !== "object" || Array.isArray(targetProfile)) throw new Error("INVALID_PROFILE");
        } catch {
          return json({ error: "invalid_user_profile" }, 500);
        }
        const actorScope: LeaveAccountScope = {
          id: actor.id, role: actor.role as LeaveAccountScope["role"],
          matricule: actor.matricule, fullName: actor.full_name, profile: actorProfile,
        };
        const targetScope: LeaveAccountScope = {
          id: targetRow.id, role: targetRow.role as LeaveAccountScope["role"],
          matricule: targetRow.matricule, fullName: targetRow.full_name, profile: targetProfile,
        };
        let allAccounts: LeaveAccountScope[] = [targetScope];
        let teams: LeaveTeamScope[] = [];
        if (actor.role === "supervisor") {
          const accountRows = await env.DB.prepare(
            "SELECT id, role, matricule, full_name, profile_json FROM users WHERE account_status = 'actif'"
          ).all<{ id: string; role: string; matricule: string | null; full_name: string; profile_json: string }>();
          allAccounts = (accountRows.results ?? []).map((row) => {
            let profile: Record<string, unknown> = {};
            try { profile = JSON.parse(row.profile_json) as Record<string, unknown>; } catch { /* empty scope */ }
            return {
              id: row.id, role: row.role as LeaveAccountScope["role"], matricule: row.matricule,
              fullName: row.full_name, profile,
            };
          });
          const teamRows = await env.DB.prepare(
            "SELECT payload FROM app_records WHERE collection = 'teams' AND owner_user_id IS NULL"
          ).all<{ payload: string }>();
          teams = (teamRows.results ?? []).flatMap((row) => {
            try {
              const team = JSON.parse(row.payload) as Record<string, unknown>;
              return typeof team.id === "string"
                ? [{ id: team.id, supervisorId: typeof team.supervisorId === "string" ? team.supervisorId : null }]
                : [];
            } catch { return []; }
          });
        }
        if (!canManageLeaveTarget(actorScope, targetScope, allAccounts, teams, permissions.includes("manage:leaves"))) {
          return json({ error: "forbidden" }, 403);
        }

        let period;
        try {
          period = normalizeLeavePeriod({
            startDate: body.startDate ?? existing.startDate,
            endDate: body.endDate ?? existing.endDate,
            startTime: body.startTime ?? existing.startTime,
            endTime: body.endTime ?? existing.endTime,
            motif: body.motif === undefined ? existing.motif : body.motif,
            status: body.status ?? existing.status,
          }, existing.status);
        } catch (error) {
          return json({ error: error instanceof Error ? error.message : "invalid_leave_period" }, 400);
        }
        if (period.status === "valide") {
          const leaveRows = await env.DB.prepare(
            "SELECT payload FROM app_records WHERE collection = 'leaves' AND owner_user_id = ?"
          ).bind(leaveRow.owner_user_id).all<{ payload: string }>();
          let existingLeaves: LeaveRecordShape[];
          try {
            existingLeaves = (leaveRows.results ?? []).map((row) => JSON.parse(row.payload) as LeaveRecordShape);
          } catch {
            return json({ error: "invalid_existing_leave_data" }, 500);
          }
          if (hasApprovedLeaveConflict(existingLeaves, leaveRow.owner_user_id, period, leaveId)) {
            return json({ error: "leave_period_conflict" }, 409);
          }
        }

        const previousActorUpdatedAt = Date.parse(actor.updated_at);
        const previousLeaveUpdatedAt = Date.parse(leaveRow.updated_at);
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousActorUpdatedAt) ? previousActorUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousLeaveUpdatedAt) ? previousLeaveUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const updatedLeave = buildUpdatedLeaveRecord(
          existing, actorScope, period, now, "lvt_" + hex(crypto.getRandomValues(new Uint8Array(12))),
        );
        const responseBody = { leave: updatedLeave };
        const statements: D1Statement[] = [
          env.DB.prepare(
            "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = 'leaves' AND record_id = ? AND owner_user_id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedLeave), now, actor.id, leaveId, leaveRow.owner_user_id, leaveRow.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, 'leave.update', 'leave', ?, ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, leaveId,
            JSON.stringify(existing), JSON.stringify(updatedLeave), "Mise à jour d'une demande de congé", now),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("LEAVE_UPDATE_FAILED");
          }
        } catch (error) {
          console.error("LEAVE_UPDATE_FAILED", error);
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "leave_update_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/quality-controls/review") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJsonLimited(request, 200_000);
        if (!body.value) return json({ error: body.error ?? "invalid_json" }, body.error === "body_too_large" ? 413 : 400);
        const operationId = body.value.operationId;
        const qualityRecordId = typeof body.value.qualityRecordId === "string" ? body.value.qualityRecordId.trim() : "";
        const status = body.value.status;
        const observations = typeof body.value.observations === "string" ? body.value.observations.trim() : "";
        const rawCriteriaResults = body.value.criteriaResults;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!qualityRecordId || !["valide", "valide_observation", "a_corriger", "rejete"].includes(String(status))) {
          return json({ error: "invalid_quality_review" }, 400);
        }
        if (observations.length > 2000 || !Array.isArray(rawCriteriaResults) || rawCriteriaResults.length > 100) {
          return json({ error: "invalid_quality_review" }, 400);
        }
        const requestDigest = await digestDataMutationRequest([{
          qualityRecordId, status, criteriaResults: rawCriteriaResults, observations,
        }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }

        const permissionRows = await env.DB.prepare(
          "SELECT permission, enabled FROM supervisor_permissions"
        ).all<{ permission: string; enabled: number }>();
        const permissions = resolveEffectivePermissions(
          actor.role as "admin" | "manager" | "supervisor" | "employee",
          permissionRows.results ?? [],
        );
        if (!permissions.includes("manage:quality")) return json({ error: "forbidden" }, 403);

        const qcRow = await env.DB.prepare(
          "SELECT payload, updated_at, owner_user_id FROM app_records WHERE collection = 'quality_records' AND record_id = ?"
        ).bind(qualityRecordId).first<{ payload: string; updated_at: string; owner_user_id: string | null }>();
        if (!qcRow || !qcRow.owner_user_id) return json({ error: "quality_record_not_found" }, 404);
        let qualityRecord: Record<string, unknown>;
        try {
          qualityRecord = JSON.parse(qcRow.payload) as Record<string, unknown>;
        } catch {
          return json({ error: "invalid_quality_record" }, 500);
        }
        if (!qualityRecord || qualityRecord.id !== qualityRecordId ||
            qualityRecord.employeeId !== qcRow.owner_user_id ||
            !["en_attente", "valide", "valide_observation", "a_corriger", "rejete"].includes(String(qualityRecord.status))) {
          return json({ error: "invalid_quality_record" }, 500);
        }

        if (actor.role === "supervisor") {
          if (typeof qualityRecord.projectId !== "string" || !qualityRecord.projectId) {
            return json({ error: "forbidden" }, 403);
          }
          let actorProfile: Record<string, unknown>;
          try {
            actorProfile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          } catch {
            return json({ error: "invalid_user_profile" }, 500);
          }
          const projectRow = await env.DB.prepare(
            "SELECT payload FROM app_records WHERE collection = 'projects' AND record_id = ? AND owner_user_id IS NULL"
          ).bind(qualityRecord.projectId).first<{ payload: string }>();
          if (!projectRow) return json({ error: "forbidden" }, 403);
          let project: Record<string, unknown>;
          try {
            project = JSON.parse(projectRow.payload) as Record<string, unknown>;
          } catch {
            return json({ error: "invalid_project_data" }, 500);
          }
          const teamId = typeof actorProfile.teamId === "string" ? actorProfile.teamId : "";
          const assignedTeamIds = Array.isArray(project.assignedTeamIds) ? project.assignedTeamIds : [];
          const addedEmployeeIds = Array.isArray(project.addedEmployeeIds) ? project.addedEmployeeIds : [];
          const excludedEmployeeIds = Array.isArray(project.excludedEmployeeIds) ? project.excludedEmployeeIds : [];
          const projectAccessible = project.active === true &&
            (addedEmployeeIds.includes(actor.id) ||
              Boolean(teamId && assignedTeamIds.includes(teamId) && !excludedEmployeeIds.includes(actor.id)));
          if (!projectAccessible) return json({ error: "forbidden" }, 403);
        }

        const criterionRows = await env.DB.prepare(
          "SELECT payload FROM app_records WHERE collection = 'quality_criteria' AND owner_user_id IS NULL"
        ).all<{ payload: string }>();
        const criteria = new Map<string, string>();
        try {
          for (const row of criterionRows.results ?? []) {
            const criterion = JSON.parse(row.payload) as Record<string, unknown>;
            if (typeof criterion.id === "string" && typeof criterion.label === "string" && criterion.active === true) {
              criteria.set(criterion.id, criterion.label);
            }
          }
        } catch {
          return json({ error: "invalid_quality_criteria" }, 500);
        }
        const seenCriteria = new Set<string>();
        const criteriaResults: Array<{ criterionId: string; label: string; rating: string }> = [];
        for (const raw of rawCriteriaResults) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) return json({ error: "invalid_quality_criterion_result" }, 400);
          const result = raw as Record<string, unknown>;
          const criterionId = typeof result.criterionId === "string" ? result.criterionId : "";
          const rating = result.rating;
          const label = criteria.get(criterionId);
          if (!criterionId || seenCriteria.has(criterionId) ||
              !["conforme", "non_conforme", "non_applicable"].includes(String(rating)) ||
              !label) return json({ error: "invalid_quality_criterion_result" }, 400);
          seenCriteria.add(criterionId);
          criteriaResults.push({ criterionId, label, rating: String(rating) });
        }

        const activityRow = await env.DB.prepare(
          "SELECT payload, updated_at FROM app_records WHERE collection = 'activities' AND record_id = ? AND owner_user_id = ?"
        ).bind(String(qualityRecord.activityId), qcRow.owner_user_id).first<{ payload: string; updated_at: string }>();
        if (!activityRow) return json({ error: "quality_activity_not_found" }, 500);
        let activity: Record<string, unknown>;
        try {
          activity = JSON.parse(activityRow.payload) as Record<string, unknown>;
        } catch {
          return json({ error: "invalid_quality_activity" }, 500);
        }
        if (activity.id !== qualityRecord.activityId || activity.userId !== qcRow.owner_user_id) {
          return json({ error: "invalid_quality_activity" }, 500);
        }
        const previousActorUpdatedAt = Date.parse(actor.updated_at);
        const previousQcUpdatedAt = Date.parse(qcRow.updated_at);
        const previousActivityUpdatedAt = Date.parse(activityRow.updated_at);
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousActorUpdatedAt) ? previousActorUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousQcUpdatedAt) ? previousQcUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousActivityUpdatedAt) ? previousActivityUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const updatedQualityRecord = {
          ...qualityRecord,
          status,
          criteriaResults,
          observations,
          controllerName: actor.full_name,
          controlledAt: now,
        };
        const updatedActivity = {
          ...activity,
          status: status === "valide" || status === "valide_observation" ? "valide" : "en_controle",
        };
        const responseBody = { qualityRecord: updatedQualityRecord, activity: updatedActivity };
        const statements: D1Statement[] = [
          env.DB.prepare(
            "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = 'quality_records' AND record_id = ? AND owner_user_id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedQualityRecord), now, actor.id, qualityRecordId, qcRow.owner_user_id, qcRow.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = 'activities' AND record_id = ? AND owner_user_id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedActivity), now, actor.id, String(qualityRecord.activityId), qcRow.owner_user_id, activityRow.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, 'quality.review', 'quality_control', ?, ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, qualityRecordId,
            JSON.stringify(qualityRecord), JSON.stringify(updatedQualityRecord), observations, now),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("QUALITY_REVIEW_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "quality_review_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/correction-requests") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const activityId = typeof body.activityId === "string" ? body.activityId.trim() : "";
        const reason = typeof body.reason === "string" ? body.reason.trim() : "";
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!activityId || !reason || reason.length > 1000) return json({ error: "invalid_correction_request" }, 400);
        const requestDigest = await digestDataMutationRequest([{ activityId, reason }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const activityRow = await env.DB.prepare(
          "SELECT payload FROM app_records WHERE collection = 'activities' AND record_id = ? AND owner_user_id = ?"
        ).bind(activityId, actor.id).first<{ payload: string }>();
        if (!activityRow) return json({ error: "activity_not_found" }, 404);
        let activity: Record<string, unknown>;
        try {
          activity = JSON.parse(activityRow.payload) as Record<string, unknown>;
        } catch {
          return json({ error: "invalid_activity_data" }, 500);
        }
        if (!activity || activity.id !== activityId || activity.userId !== actor.id) {
          return json({ error: "invalid_activity_data" }, 500);
        }
        let profile: Record<string, unknown>;
        try {
          profile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new Error("INVALID_PROFILE");
        } catch {
          return json({ error: "invalid_user_profile" }, 500);
        }
        const previousUserUpdatedAt = Date.parse(actor.updated_at);
        const now = new Date(Math.max(Date.now(), Number.isFinite(previousUserUpdatedAt) ? previousUserUpdatedAt + 1 : Date.now())).toISOString();
        const dossierRef = typeof activity.dossierRef === "string" && activity.dossierRef
          ? activity.dossierRef
          : (typeof activity.formVersionNumber === "number" ? `v${activity.formVersionNumber}` : "—");
        const correctionRequest = {
          id: "corr_" + hex(crypto.getRandomValues(new Uint8Array(16))),
          activityId,
          dossierRef,
          activityLabel: typeof activity.taskTitle === "string" && activity.taskTitle
            ? activity.taskTitle
            : (typeof activity.projectName === "string" && activity.projectName ? activity.projectName : "Traitement"),
          employeeId: actor.id,
          employeeName: actor.full_name,
          teamId: typeof profile.teamId === "string" ? profile.teamId : "",
          reason,
          requestedAt: now,
          status: "en_attente",
        };
        const responseBody = { request: correctionRequest };
        const statements: D1Statement[] = [
          env.DB.prepare(
            "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'correction_requests', ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(correctionRequest.id, actor.id, JSON.stringify(correctionRequest), now, now, actor.id, actor.id, actor.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, after_json, reason, created_at) VALUES (?, ?, 'correction_request.create', 'correction_request', ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id,
            correctionRequest.id, JSON.stringify(correctionRequest), reason, now),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("CORRECTION_REQUEST_CREATE_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "correction_request_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/correction-requests/review") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
        const decision = body.decision;
        const note = typeof body.note === "string" ? body.note.trim() : "";
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!requestId || (decision !== "approuvee" && decision !== "refusee") || note.length > 1000) {
          return json({ error: "invalid_correction_review" }, 400);
        }
        const requestDigest = await digestDataMutationRequest([{ requestId, decision, note }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const permissionRows = await env.DB.prepare(
          "SELECT permission, enabled FROM supervisor_permissions"
        ).all<{ permission: string; enabled: number }>();
        const permissions = resolveEffectivePermissions(
          actor.role as "admin" | "manager" | "supervisor" | "employee",
          permissionRows.results ?? [],
        );
        if (!permissions.includes("manage:quality")) return json({ error: "forbidden" }, 403);
        const requestRow = await env.DB.prepare(
          "SELECT payload, updated_at, owner_user_id FROM app_records WHERE collection = 'correction_requests' AND record_id = ?"
        ).bind(requestId).first<{ payload: string; updated_at: string; owner_user_id: string | null }>();
        if (!requestRow || !requestRow.owner_user_id) return json({ error: "correction_request_not_found" }, 404);
        let correctionRequest: Record<string, unknown>;
        try {
          correctionRequest = JSON.parse(requestRow.payload) as Record<string, unknown>;
        } catch {
          return json({ error: "invalid_correction_request" }, 500);
        }
        if (!correctionRequest || correctionRequest.id !== requestId ||
            correctionRequest.employeeId !== requestRow.owner_user_id ||
            correctionRequest.status !== "en_attente") return json({ error: "correction_request_not_pending" }, 409);
        if (actor.role === "supervisor") {
          let actorProfile: Record<string, unknown>;
          try {
            actorProfile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          } catch {
            return json({ error: "invalid_user_profile" }, 500);
          }
          const actorTeamId = typeof actorProfile.teamId === "string" ? actorProfile.teamId : "";
          const teamRows = await env.DB.prepare(
            "SELECT payload FROM app_records WHERE collection = 'teams' AND owner_user_id IS NULL"
          ).all<{ payload: string }>();
          const supervisedTeamIds = (teamRows.results ?? []).flatMap((row) => {
            try {
              const team = JSON.parse(row.payload) as Record<string, unknown>;
              return team.supervisorId === actor.id && typeof team.id === "string" ? [team.id] : [];
            } catch { return []; }
          });
          const targetTeamId = typeof correctionRequest.teamId === "string" ? correctionRequest.teamId : "";
          const hasExplicitScope = Boolean(actorTeamId) || supervisedTeamIds.length > 0;
          if (hasExplicitScope && ![actorTeamId, ...supervisedTeamIds].includes(targetTeamId)) {
            return json({ error: "forbidden" }, 403);
          }
        }

        const previousUpdatedAt = Date.parse(requestRow.updated_at);
        const now = new Date(Math.max(Date.now(), Number.isFinite(previousUpdatedAt) ? previousUpdatedAt + 1 : Date.now())).toISOString();
        const updatedRequest = {
          ...correctionRequest,
          status: decision,
          reviewedBy: actor.full_name,
          reviewedAt: now,
          reviewNote: note || undefined,
        };
        const responseBody = { request: updatedRequest };
        const statements: D1Statement[] = [
          env.DB.prepare(
            "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = 'correction_requests' AND record_id = ? AND owner_user_id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedRequest), now, actor.id, requestId, requestRow.owner_user_id, requestRow.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, 'correction_request.review', 'correction_request', ?, ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, requestId,
            JSON.stringify(correctionRequest), JSON.stringify(updatedRequest), note || correctionRequest.reason, now),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("CORRECTION_REQUEST_REVIEW_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "correction_review_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/planning/manual-row") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        const accessRow = await env.DB.prepare(
          "SELECT enabled FROM planning_access WHERE user_id = ?"
        ).bind(actor.id).first<{ enabled: number }>();
        if (!canAccessPlanning(actor.role as "admin" | "manager" | "supervisor" | "employee", accessRow?.enabled)) {
          return json({ error: "forbidden" }, 403);
        }
        const dateYmd = body.dateYmd;
        const slotIndex = body.slotIndex;
        const validYmd = (value: unknown): value is string => {
          if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
          const date = new Date(value + "T00:00:00.000Z");
          return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
        };
        const validTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
        if (!validYmd(dateYmd) || !Number.isSafeInteger(slotIndex) || Number(slotIndex) < 0 || Number(slotIndex) > 500) {
          return json({ error: "invalid_planning_row" }, 400);
        }
        const fields = ["matricule", "employeeName", "startTime", "endTime", "motif", "remplacant"] as const;
        const values: Record<string, string> = {};
        for (const field of fields) {
          const value = body[field] === undefined || body[field] === null ? "" : body[field];
          if (typeof value !== "string" || value.length > (field === "motif" ? 1000 : 200)) {
            return json({ error: "invalid_planning_row" }, 400);
          }
          values[field] = value.trim();
        }
        if ((values.startTime && !validTime(values.startTime)) ||
            (values.endTime && !validTime(values.endTime)) ||
            (values.startTime && values.endTime && values.endTime <= values.startTime)) {
          return json({ error: "invalid_planning_time" }, 400);
        }
        const weekInput = validYmd(body.weekStartYmd) ? body.weekStartYmd : dateYmd;
        const weekDate = new Date(weekInput + "T00:00:00.000Z");
        const mondayOffset = (weekDate.getUTCDay() + 6) % 7;
        weekDate.setUTCDate(weekDate.getUTCDate() - mondayOffset);
        const weekStartYmd = weekDate.toISOString().slice(0, 10);
        const isEmpty = fields.every((field) => !values[field]);
        const requestDigest = await digestDataMutationRequest([{
          dateYmd, slotIndex, weekStartYmd, ...values,
        }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const existingRows = await env.DB.prepare(
          "SELECT record_id, payload, updated_at FROM app_records WHERE collection = 'planning_manual_rows' AND owner_user_id IS NULL AND json_extract(payload, '$.dateYmd') = ? AND json_extract(payload, '$.slotIndex') = ?"
        ).bind(dateYmd, slotIndex).all<{ record_id: string; payload: string; updated_at: string }>();
        if ((existingRows.results ?? []).length > 1) return json({ error: "duplicate_planning_row" }, 500);
        const existingRow = existingRows.results?.[0] ?? null;
        let existingPayload: Record<string, unknown> | null = null;
        if (existingRow) {
          try {
            existingPayload = JSON.parse(existingRow.payload) as Record<string, unknown>;
          } catch {
            return json({ error: "invalid_planning_row_data" }, 500);
          }
        }
        const previousActorUpdatedAt = Date.parse(actor.updated_at);
        const previousRowUpdatedAt = existingRow ? Date.parse(existingRow.updated_at) : 0;
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousActorUpdatedAt) ? previousActorUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousRowUpdatedAt) ? previousRowUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const rowId = existingRow?.record_id ?? "plm_" + hex(crypto.getRandomValues(new Uint8Array(16)));
        const nextRow = isEmpty ? null : {
          id: rowId,
          weekStartYmd,
          dateYmd,
          slotIndex: Number(slotIndex),
          ...values,
          updatedAt: now,
          updatedByName: actor.full_name,
          updatedById: actor.id,
        };
        const responseBody = { row: nextRow, deleted: isEmpty && Boolean(existingRow) };
        const statements: D1Statement[] = [];
        if (existingRow && isEmpty) {
          statements.push(env.DB.prepare(
            "DELETE FROM app_records WHERE collection = 'planning_manual_rows' AND record_id = ? AND owner_user_id IS NULL AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(existingRow.record_id, existingRow.updated_at));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind());
        } else if (existingRow && nextRow) {
          statements.push(env.DB.prepare(
            "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = 'planning_manual_rows' AND record_id = ? AND owner_user_id IS NULL AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(nextRow), now, actor.id, existingRow.record_id, existingRow.updated_at));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind());
        } else if (!existingRow && nextRow) {
          statements.push(env.DB.prepare(
            "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'planning_manual_rows', ?, NULL, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(rowId, JSON.stringify(nextRow), now, now, actor.id));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind());
        }
        if (nextRow || existingRow) {
          statements.push(env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, 'planning.manual_row', 'planning_manual_row', ?, ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, rowId,
            existingPayload ? JSON.stringify(existingPayload) : null,
            nextRow ? JSON.stringify(nextRow) : null,
            isEmpty ? "Suppression d'une ligne manuelle" : "Modification d'une ligne manuelle", now));
        }
        statements.push(env.DB.prepare(
          "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
        ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now));
        statements.push(env.DB.prepare(`
          INSERT INTO users (
            id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          )
          SELECT id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
        `).bind());
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("PLANNING_MANUAL_ROW_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "planning_row_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/planning/day-row/add") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const dateYmd = body.dateYmd;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (typeof dateYmd !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateYmd) ||
            !Number.isFinite(Date.parse(dateYmd + "T00:00:00.000Z")) ||
            new Date(dateYmd + "T00:00:00.000Z").toISOString().slice(0, 10) !== dateYmd) {
          return json({ error: "invalid_planning_date" }, 400);
        }
        const accessRow = await env.DB.prepare(
          "SELECT enabled FROM planning_access WHERE user_id = ?"
        ).bind(actor.id).first<{ enabled: number }>();
        if (!canAccessPlanning(actor.role as "admin" | "manager" | "supervisor" | "employee", accessRow?.enabled)) {
          return json({ error: "forbidden" }, 403);
        }
        const requestDigest = await digestDataMutationRequest([{ action: "add-day-row", dateYmd }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const countRow = await env.DB.prepare(
          "SELECT payload, updated_at FROM app_records WHERE collection = 'planning_day_counts' AND record_id = ? AND owner_user_id IS NULL"
        ).bind(dateYmd).first<{ payload: string; updated_at: string }>();
        let storedCount = 10;
        if (countRow) {
          try {
            const parsedCount = JSON.parse(countRow.payload) as Record<string, unknown>;
            if (!Number.isSafeInteger(parsedCount.count) || Number(parsedCount.count) < 0) throw new Error("INVALID_COUNT");
            storedCount = Number(parsedCount.count);
          } catch {
            return json({ error: "invalid_planning_day_count" }, 500);
          }
        }
        const manualRows = await env.DB.prepare(
          "SELECT payload FROM app_records WHERE collection = 'planning_manual_rows' AND owner_user_id IS NULL AND json_extract(payload, '$.dateYmd') = ?"
        ).bind(dateYmd).all<{ payload: string }>();
        let highestSlot = -1;
        try {
          for (const row of manualRows.results ?? []) {
            const parsedRow = JSON.parse(row.payload) as Record<string, unknown>;
            if (!Number.isSafeInteger(parsedRow.slotIndex) || Number(parsedRow.slotIndex) < 0) {
              throw new Error("INVALID_SLOT");
            }
            highestSlot = Math.max(highestSlot, Number(parsedRow.slotIndex));
          }
        } catch {
          return json({ error: "invalid_planning_row_data" }, 500);
        }
        const currentCount = Math.max(10, storedCount, highestSlot + 1);
        const nextCount = currentCount + 1;
        const previousActorUpdatedAt = Date.parse(actor.updated_at);
        const previousCountUpdatedAt = countRow ? Date.parse(countRow.updated_at) : 0;
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousActorUpdatedAt) ? previousActorUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousCountUpdatedAt) ? previousCountUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const payload = JSON.stringify({ id: dateYmd, count: nextCount });
        const responseBody = { count: nextCount };
        const statements: D1Statement[] = [
          countRow
            ? env.DB.prepare(
                "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = 'planning_day_counts' AND record_id = ? AND owner_user_id IS NULL AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
              ).bind(payload, now, actor.id, dateYmd, countRow.updated_at)
            : env.DB.prepare(
                "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'planning_day_counts', ?, NULL, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
              ).bind(dateYmd, payload, now, now, actor.id),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, 'planning.day_row.add', 'planning_day', ?, ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, dateYmd,
            countRow?.payload ?? null, payload, "Ajout d'une ligne au Planning", now),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("PLANNING_DAY_ROW_ADD_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "planning_day_row_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/planning/manual-row/delete") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const dateYmd = body.dateYmd;
        const slotIndex = body.slotIndex;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (typeof dateYmd !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateYmd) ||
            !Number.isFinite(Date.parse(dateYmd + "T00:00:00.000Z")) ||
            new Date(dateYmd + "T00:00:00.000Z").toISOString().slice(0, 10) !== dateYmd ||
            !Number.isSafeInteger(slotIndex) || Number(slotIndex) < 0 || Number(slotIndex) > 500) {
          return json({ error: "invalid_planning_row" }, 400);
        }
        const accessRow = await env.DB.prepare(
          "SELECT enabled FROM planning_access WHERE user_id = ?"
        ).bind(actor.id).first<{ enabled: number }>();
        if (!canAccessPlanning(actor.role as "admin" | "manager" | "supervisor" | "employee", accessRow?.enabled)) {
          return json({ error: "forbidden" }, 403);
        }
        const requestDigest = await digestDataMutationRequest([{ action: "delete-day-row", dateYmd, slotIndex }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const rowsResult = await env.DB.prepare(
          "SELECT record_id, payload, updated_at FROM app_records WHERE collection = 'planning_manual_rows' AND owner_user_id IS NULL AND json_extract(payload, '$.dateYmd') = ?"
        ).bind(dateYmd).all<{ record_id: string; payload: string; updated_at: string }>();
        const rows = rowsResult.results ?? [];
        let highestSlot = -1;
        let targetRow: { record_id: string; payload: string; updated_at: string } | null = null;
        try {
          for (const row of rows) {
            const parsedRow = JSON.parse(row.payload) as Record<string, unknown>;
            if (!Number.isSafeInteger(parsedRow.slotIndex) || Number(parsedRow.slotIndex) < 0) {
              throw new Error("INVALID_SLOT");
            }
            const rowSlot = Number(parsedRow.slotIndex);
            highestSlot = Math.max(highestSlot, rowSlot);
            if (rowSlot === Number(slotIndex)) {
              if (targetRow) throw new Error("DUPLICATE_SLOT");
              targetRow = row;
            }
          }
        } catch {
          return json({ error: "invalid_planning_row_data" }, 500);
        }
        const countRow = await env.DB.prepare(
          "SELECT payload, updated_at FROM app_records WHERE collection = 'planning_day_counts' AND record_id = ? AND owner_user_id IS NULL"
        ).bind(dateYmd).first<{ payload: string; updated_at: string }>();
        let storedCount = 10;
        if (countRow) {
          try {
            const parsedCount = JSON.parse(countRow.payload) as Record<string, unknown>;
            if (!Number.isSafeInteger(parsedCount.count) || Number(parsedCount.count) < 0) throw new Error("INVALID_COUNT");
            storedCount = Number(parsedCount.count);
          } catch {
            return json({ error: "invalid_planning_day_count" }, 500);
          }
        }
        const currentCount = Math.max(10, storedCount, highestSlot + 1);
        const nextCount = Number(slotIndex) >= 10 ? Math.max(10, currentCount - 1) : currentCount;
        const previousActorUpdatedAt = Date.parse(actor.updated_at);
        const previousCountUpdatedAt = countRow ? Date.parse(countRow.updated_at) : 0;
        const previousTargetUpdatedAt = targetRow ? Date.parse(targetRow.updated_at) : 0;
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousActorUpdatedAt) ? previousActorUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousCountUpdatedAt) ? previousCountUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousTargetUpdatedAt) ? previousTargetUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const responseBody = { count: nextCount };
        const statements: D1Statement[] = [];
        if (targetRow) {
          statements.push(env.DB.prepare(
            "DELETE FROM app_records WHERE collection = 'planning_manual_rows' AND record_id = ? AND owner_user_id IS NULL AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(targetRow.record_id, targetRow.updated_at));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind());
        }
        if (Number(slotIndex) >= 10) {
          statements.push(env.DB.prepare(
            "UPDATE app_records SET payload = json_set(payload, '$.slotIndex', json_extract(payload, '$.slotIndex') - 1), updated_at = ?, updated_by = ? WHERE collection = 'planning_manual_rows' AND owner_user_id IS NULL AND json_extract(payload, '$.dateYmd') = ? AND json_extract(payload, '$.slotIndex') > ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(now, actor.id, dateYmd, slotIndex));
          const countPayload = JSON.stringify({ id: dateYmd, count: nextCount });
          statements.push(
            countRow
              ? env.DB.prepare(
                  "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = 'planning_day_counts' AND record_id = ? AND owner_user_id IS NULL AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
                ).bind(countPayload, now, actor.id, dateYmd, countRow.updated_at)
              : env.DB.prepare(
                  "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'planning_day_counts', ?, NULL, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
                ).bind(dateYmd, countPayload, now, now, actor.id),
            env.DB.prepare(`
              INSERT INTO users (
                id, username, username_normalized, matricule, matricule_normalized,
                email, email_normalized, full_name, role, account_status, is_primary_admin,
                password_hash, profile_json, created_at, updated_at
              )
              SELECT id, username, username_normalized, matricule, matricule_normalized,
                email, email_normalized, full_name, role, account_status, is_primary_admin,
                password_hash, profile_json, created_at, updated_at
              FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
            `).bind(),
          );
        }
        if (targetRow || Number(slotIndex) >= 10) {
          statements.push(env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, 'planning.manual_row.delete', 'planning_day', ?, ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, dateYmd,
            targetRow?.payload ?? null, JSON.stringify({ count: nextCount, deletedSlot: Number(slotIndex) }),
            "Suppression d'une ligne du Planning", now));
        }
        statements.push(env.DB.prepare(
          "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
        ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now));
        statements.push(env.DB.prepare(`
          INSERT INTO users (
            id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          )
          SELECT id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
        `).bind());
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("PLANNING_MANUAL_ROW_DELETE_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "planning_row_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/planning/access") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (actor.role !== "admin") return json({ error: "forbidden" }, 403);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJson(request);
        if (!body) return json({ error: "invalid_json" }, 400);
        const operationId = body.operationId;
        const targetUserId = typeof body.userId === "string" ? body.userId.trim() : "";
        const authorized = body.authorized;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!targetUserId || typeof authorized !== "boolean") return json({ error: "invalid_planning_access" }, 400);
        const requestDigest = await digestDataMutationRequest([{ userId: targetUserId, authorized }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const targetUser = await env.DB.prepare(
          "SELECT id, role, full_name FROM users WHERE id = ? AND account_status = 'actif'"
        ).bind(targetUserId).first<{ id: string; role: string; full_name: string }>();
        if (!targetUser) return json({ error: "user_not_found" }, 404);
        if (targetUser.role === "admin") return json({ error: "admin_already_has_planning_access" }, 400);
        const existingAccess = await env.DB.prepare(
          "SELECT enabled, updated_at FROM planning_access WHERE user_id = ?"
        ).bind(targetUserId).first<{ enabled: number; updated_at: string }>();
        const currentAuthorized = existingAccess?.enabled === 1;
        const previousActorUpdatedAt = Date.parse(actor.updated_at);
        const previousAccessUpdatedAt = existingAccess ? Date.parse(existingAccess.updated_at) : 0;
        const now = new Date(Math.max(
          Date.now(),
          Number.isFinite(previousActorUpdatedAt) ? previousActorUpdatedAt + 1 : Date.now(),
          Number.isFinite(previousAccessUpdatedAt) ? previousAccessUpdatedAt + 1 : Date.now(),
        )).toISOString();
        const responseBody = { userId: targetUserId, authorized, changed: currentAuthorized !== authorized };
        const statements: D1Statement[] = [];
        if (authorized && !currentAuthorized) {
          statements.push(env.DB.prepare(
            "INSERT INTO planning_access (user_id, enabled, updated_at, updated_by) SELECT ?, 1, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND account_status = 'actif') AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed')) ON CONFLICT(user_id) DO UPDATE SET enabled = 1, updated_at = excluded.updated_at, updated_by = excluded.updated_by"
          ).bind(targetUserId, now, actor.id, targetUserId));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind());
        } else if (!authorized && currentAuthorized) {
          statements.push(env.DB.prepare(
            "DELETE FROM planning_access WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(targetUserId));
          statements.push(env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind());
        }
        if (currentAuthorized !== authorized) {
          statements.push(env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, 'planning.access', 'planning_access', ?, ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, targetUserId,
            JSON.stringify({ authorized: currentAuthorized }),
            JSON.stringify({ authorized, userName: targetUser.full_name }),
            authorized ? "Autorisation d'accès au Planning" : "Retrait de l'accès au Planning", now));
        }
        statements.push(env.DB.prepare(
          "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
        ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now));
        statements.push(env.DB.prepare(`
          INSERT INTO users (
            id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          )
          SELECT id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
        `).bind());
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("PLANNING_ACCESS_UPDATE_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "planning_access_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      if (request.method === "POST" && path === "/api/schedules/save") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
        const body = await readJsonLimited(request, 100_000);
        if (!body.value) return json({ error: body.error ?? "invalid_json" }, body.error === "body_too_large" ? 413 : 400);
        const operationId = body.value.operationId;
        const userId = typeof body.value.userId === "string" ? body.value.userId.trim() : "";
        const plannedStart = body.value.plannedStart;
        const plannedEnd = body.value.plannedEnd;
        const restDays = body.value.restDays;
        const isCustom = body.value.isCustom;
        const exceptionNote = body.value.exceptionNote === undefined ? "" : body.value.exceptionNote;
        if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
        if (!userId || typeof plannedStart !== "string" || typeof plannedEnd !== "string" ||
            !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(plannedStart) ||
            !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(plannedEnd) || plannedEnd <= plannedStart ||
            !Array.isArray(restDays) || restDays.length > 7 ||
            restDays.some((day) => typeof day !== "string" || !day.trim() || day.trim().length > 30) ||
            new Set(restDays.map((day) => String(day).trim().toLowerCase())).size !== restDays.length || typeof isCustom !== "boolean" ||
            typeof exceptionNote !== "string" || exceptionNote.length > 500) {
          return json({ error: "invalid_employee_schedule" }, 400);
        }
        const normalizedRestDays = (restDays as string[]).map((day) => day.trim());
        const requestDigest = await digestDataMutationRequest([{
          userId, plannedStart, plannedEnd, restDays: normalizedRestDays, isCustom, exceptionNote,
        }]);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const permissionRows = await env.DB.prepare(
          "SELECT permission, enabled FROM supervisor_permissions"
        ).all<{ permission: string; enabled: number }>();
        const permissions = resolveEffectivePermissions(
          actor.role as "admin" | "manager" | "supervisor" | "employee",
          permissionRows.results ?? [],
        );
        if (!permissions.includes("manage:schedules")) return json({ error: "forbidden" }, 403);
        const targetRow = await env.DB.prepare(
          "SELECT id, role, matricule, full_name, profile_json, updated_at FROM users WHERE id = ? AND account_status = 'actif'"
        ).bind(userId).first<{
          id: string; role: string; matricule: string | null; full_name: string;
          profile_json: string; updated_at: string;
        }>();
        if (!targetRow) return json({ error: "employee_not_found" }, 404);
        let actorProfile: Record<string, unknown>;
        let targetProfile: Record<string, unknown>;
        try {
          actorProfile = JSON.parse(actor.profile_json) as Record<string, unknown>;
          targetProfile = JSON.parse(targetRow.profile_json) as Record<string, unknown>;
          if (!actorProfile || typeof actorProfile !== "object" || Array.isArray(actorProfile) ||
              !targetProfile || typeof targetProfile !== "object" || Array.isArray(targetProfile)) throw new Error("INVALID_PROFILE");
        } catch {
          return json({ error: "invalid_user_profile" }, 500);
        }
        const actorScope: LeaveAccountScope = {
          id: actor.id, role: actor.role as LeaveAccountScope["role"],
          matricule: actor.matricule, fullName: actor.full_name, profile: actorProfile,
        };
        const targetScope: LeaveAccountScope = {
          id: targetRow.id, role: targetRow.role as LeaveAccountScope["role"],
          matricule: targetRow.matricule, fullName: targetRow.full_name, profile: targetProfile,
        };
        let allAccounts: LeaveAccountScope[] = [targetScope];
        let teams: LeaveTeamScope[] = [];
        if (actor.role === "supervisor") {
          const accountRows = await env.DB.prepare(
            "SELECT id, role, matricule, full_name, profile_json FROM users WHERE account_status = 'actif'"
          ).all<{ id: string; role: string; matricule: string | null; full_name: string; profile_json: string }>();
          allAccounts = (accountRows.results ?? []).map((row) => {
            let profile: Record<string, unknown> = {};
            try { profile = JSON.parse(row.profile_json) as Record<string, unknown>; } catch { /* empty scope */ }
            return {
              id: row.id, role: row.role as LeaveAccountScope["role"], matricule: row.matricule,
              fullName: row.full_name, profile,
            };
          });
          const teamRows = await env.DB.prepare(
            "SELECT payload FROM app_records WHERE collection = 'teams' AND owner_user_id IS NULL"
          ).all<{ payload: string }>();
          teams = (teamRows.results ?? []).flatMap((row) => {
            try {
              const team = JSON.parse(row.payload) as Record<string, unknown>;
              return typeof team.id === "string"
                ? [{ id: team.id, supervisorId: typeof team.supervisorId === "string" ? team.supervisorId : null }]
                : [];
            } catch { return []; }
          });
        }
        if (!canManageLeaveTarget(actorScope, targetScope, allAccounts, teams, permissions.includes("manage:schedules"))) {
          return json({ error: "forbidden" }, 403);
        }
        const teamId = typeof targetProfile.teamId === "string" ? targetProfile.teamId : "";
        let teamName = "";
        if (teamId) {
          const teamRow = await env.DB.prepare(
            "SELECT payload FROM app_records WHERE collection = 'teams' AND record_id = ? AND owner_user_id IS NULL"
          ).bind(teamId).first<{ payload: string }>();
          if (teamRow) {
            try {
              const team = JSON.parse(teamRow.payload) as Record<string, unknown>;
              teamName = typeof team.name === "string" ? team.name : "";
            } catch {
              return json({ error: "invalid_team_data" }, 500);
            }
          }
        }
        const scheduleRow = await env.DB.prepare(
          "SELECT payload, updated_at FROM app_records WHERE collection = 'schedules' AND record_id = ? AND owner_user_id = ?"
        ).bind(userId, userId).first<{ payload: string; updated_at: string }>();
        let previousSchedule: Record<string, unknown> | null = null;
        if (scheduleRow) {
          try {
            previousSchedule = JSON.parse(scheduleRow.payload) as Record<string, unknown>;
          } catch {
            return json({ error: "invalid_schedule_data" }, 500);
          }
        }
        const nowCandidates = [Date.parse(actor.updated_at), Date.parse(targetRow.updated_at)];
        if (scheduleRow) nowCandidates.push(Date.parse(scheduleRow.updated_at));
        const now = new Date(Math.max(Date.now(), ...nowCandidates.filter(Number.isFinite).map((value) => value + 1))).toISOString();
        const schedule = {
          userId,
          employeeName: targetRow.full_name,
          matricule: targetRow.matricule ?? "",
          teamId,
          teamName,
          plannedStart,
          plannedEnd,
          restDays: normalizedRestDays,
          isCustom,
          ...(exceptionNote.trim() ? { exceptionNote: exceptionNote.trim() } : {}),
        };
        const updatedProfile = {
          ...targetProfile,
          plannedStart,
          plannedEnd,
          restDays: normalizedRestDays,
        };
        const responseBody = { schedule };
        const statements: D1Statement[] = [
          scheduleRow
            ? env.DB.prepare(
                "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = 'schedules' AND record_id = ? AND owner_user_id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
              ).bind(JSON.stringify(schedule), now, actor.id, userId, userId, scheduleRow.updated_at)
            : env.DB.prepare(
                "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT 'schedules', ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND updated_at = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
              ).bind(userId, userId, JSON.stringify(schedule), now, now, actor.id, userId, targetRow.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "UPDATE users SET profile_json = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(JSON.stringify(updatedProfile), now, userId, targetRow.updated_at),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
          env.DB.prepare(
            "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, 'schedule.save', 'schedule', ?, ?, ?, ?, ?)"
          ).bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, userId,
            previousSchedule ? JSON.stringify(previousSchedule) : null,
            JSON.stringify(schedule), "Enregistrement de l'horaire employé", now),
          env.DB.prepare(
            "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
          ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          env.DB.prepare(`
            INSERT INTO users (
              id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            )
            SELECT id, username, username_normalized, matricule, matricule_normalized,
              email, email_normalized, full_name, role, account_status, is_primary_admin,
              password_hash, profile_json, created_at, updated_at
            FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
          `).bind(),
        ];
        try {
          const results = await env.DB.batch(statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("SCHEDULE_SAVE_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
          const message = error instanceof Error ? error.message : "";
          if (/unique|constraint/i.test(message)) return json({ error: "schedule_conflict" }, 409);
          throw error;
        }
        return json(responseBody);
      }

      // Read-only, role-filtered bootstrap. Collection names are fixed here;
      // callers cannot choose arbitrary D1 collections or bypass row filtering.
      if (request.method === "GET" && path === "/api/data/bootstrap") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);

        // Never expose a partially imported dataset. Failed imports may already
        // have committed earlier chunks, so they remain blocked until resumed
        // or explicitly rolled back.
        const pendingImport = await env.DB.prepare(
          "SELECT COUNT(*) AS total FROM migration_batches WHERE status IN ('running', 'failed')"
        ).first<{ total: number }>();
        if ((pendingImport?.total ?? 0) > 0) {
          return json({ error: "migration_in_progress" }, 503);
        }

        const collectionNames = [
          "admin_config", "schedules", "outing_requests", "companies", "tasks",
          "company_task_map", "teams", "reference_times", "objectives",
          "quality_criteria", "quality_records", "correction_requests",
          "legacy_audit_logs", "projects", "form_templates", "leaves",
          "planning_manual_rows", "planning_day_counts", "shift_states", "activities",
        ];
        const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM app_records")
          .first<{ total: number }>();
        if ((count?.total ?? 0) > 5000) {
          return json({ error: "bootstrap_too_large", maxRecords: 5000 }, 413);
        }

        const rawAccounts = await env.DB.prepare(
          "SELECT id, username, matricule, email, full_name, role, account_status, is_primary_admin, profile_json FROM users"
        ).all<{
          id: string; username: string | null; matricule: string | null; email: string | null;
          full_name: string; role: string; account_status: string; is_primary_admin: number; profile_json: string;
        }>();
        const accounts: BootstrapAccount[] = (rawAccounts.results ?? []).map((row) => {
          let profile: Record<string, unknown> = {};
          try { profile = JSON.parse(row.profile_json) as Record<string, unknown>; } catch { /* invalid profile remains empty */ }
          return {
            id: row.id,
            role: row.role as ScopeRole,
            accountStatus: row.account_status,
            teamId: typeof profile.teamId === "string" ? profile.teamId : null,
            supervisorId: typeof profile.supervisorId === "string" ? profile.supervisorId : null,
            matricule: row.matricule,
          };
        });

        const storedRows = await env.DB.prepare(
          "SELECT collection, record_id, owner_user_id, payload, updated_at FROM app_records ORDER BY collection, record_id LIMIT 5000"
        ).all<{ collection: string; record_id: string; owner_user_id: string | null; payload: string; updated_at: string }>();
        const parsedRows = (storedRows.results ?? []).flatMap((row) => {
          if (!collectionNames.includes(row.collection)) return [];
          try {
            const parsed: unknown = JSON.parse(row.payload);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
            const value = { ...(parsed as Record<string, unknown>) };
            if (typeof value.id !== "string") value.id = row.record_id;
            if ((row.collection === "activities" || row.collection === "shift_states") &&
                typeof value.userId !== "string" && row.owner_user_id) value.userId = row.owner_user_id;
            return [{ collection: row.collection, recordId: row.record_id, updatedAt: row.updated_at, value }];
          } catch {
            return [];
          }
        });

        const teamRows = parsedRows.filter((row) => row.collection === "teams").map((row) => row.value);
        const teams: ScopeTeam[] = teamRows.flatMap((value) => {
          const teamId = typeof value.id === "string" ? value.id : "";
          const supervisorId = typeof value.supervisorId === "string" ? value.supervisorId : "";
          return teamId && supervisorId ? [{ id: teamId, supervisorId }] : [];
        });
        let actorProfile: Record<string, unknown> = {};
        try { actorProfile = JSON.parse(actor.profile_json) as Record<string, unknown>; } catch { /* current user profile is empty */ }
        const actorTeamId = typeof actorProfile.teamId === "string" ? actorProfile.teamId : null;
        const scope = resolveDataScope({
          id: actor.id,
          role: actor.role as ScopeRole,
          accountStatus: actor.account_status,
          teamId: actorTeamId,
          supervisorId: typeof actorProfile.supervisorId === "string" ? actorProfile.supervisorId : null,
        }, accounts, teams);

        const storedPermissions = actor.role === "supervisor"
          ? await env.DB.prepare("SELECT permission, enabled FROM supervisor_permissions ORDER BY permission")
              .all<{ permission: string; enabled: number }>()
          : { results: [] as { permission: string; enabled: number }[] };
        const permissions = resolveEffectivePermissions(
          actor.role as "admin" | "manager" | "supervisor" | "employee",
          storedPermissions.results ?? [],
        );
        const planningRow = await env.DB.prepare(
          "SELECT enabled FROM planning_access WHERE user_id = ?"
        ).bind(actor.id).first<{ enabled: number }>();
        const planningAllowed = canAccessPlanning(
          actor.role as "admin" | "manager" | "supervisor" | "employee",
          planningRow?.enabled,
        );
        const projectRows = parsedRows.filter((row) => row.collection === "projects").map((row) => row.value);
        const projectScopeActor = { id: actor.id, role: actor.role as ScopeRole, teamId: actorTeamId };
        const accessibleProjectIds = resolveAccessibleProjectIds(
          projectScopeActor, projectRows, accounts, teams,
        );
        const qualityProjectIds = actor.role === "supervisor"
          ? resolveAccessibleProjectIds(projectScopeActor, projectRows, accounts, teams, true)
          : accessibleProjectIds;
        const bootstrapActor: BootstrapActor = {
          id: actor.id,
          role: actor.role as ScopeRole,
          scope,
          permissions: new Set(permissions),
          planningAllowed,
          accessibleProjectIds,
          qualityProjectIds,
          accounts,
        };

        const data: Record<string, unknown[]> = {};
        const versions: Record<string, Record<string, string>> = {};
        for (const collection of collectionNames) {
          const collectionRows = parsedRows.filter((row) => row.collection === collection);
          const values = collectionRows.map((row) => row.value);
          const visibleValues = filterBootstrapCollection(collection, values, bootstrapActor);
          data[collection] = visibleValues;
          const visibleIds = new Set(visibleValues.flatMap((value) =>
            value && typeof value === "object" && typeof (value as Record<string, unknown>).id === "string"
              ? [(value as Record<string, unknown>).id as string]
              : []
          ));
          versions[collection] = Object.fromEntries(collectionRows
            .filter((row) => visibleIds.has(row.recordId))
            .map((row) => [row.recordId, row.updatedAt]));
        }
        const visibleAccounts = (rawAccounts.results ?? []).filter((row) =>
          row.account_status === "actif" &&
          (actor.role === "admin" || actor.role === "manager" || scope.userIds.has(row.id))
        ).map((row) => {
          let profile: Record<string, unknown> = {};
          try { profile = JSON.parse(row.profile_json) as Record<string, unknown>; } catch { /* invalid profile remains empty */ }
          return {
            ...profile,
            id: row.id,
            username: row.username ?? undefined,
            matricule: row.matricule ?? undefined,
            email: row.email ?? undefined,
            fullName: row.full_name,
            role: row.role,
            isPrimaryAdmin: row.is_primary_admin === 1,
          };
        });

        const response = {
          schemaVersion: 1,
          actor: userResponse(actor),
          permissions,
          canAccessPlanning: planningAllowed,
          users: visibleAccounts,
          data,
          versions,
          counts: Object.fromEntries(Object.entries(data).map(([key, values]) => [key, values.length])),
        };
        if (encoder.encode(JSON.stringify(response)).length > 8 * 1024 * 1024) {
          return json({ error: "bootstrap_response_too_large", maxBytes: 8 * 1024 * 1024 }, 413);
        }
        return json(response);
      }

      // Effective permissions are calculated on the server; client-side role
      // changes cannot grant access to protected API resources.
      if (path === "/api/data/mutations" && request.method === "POST") {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        if (actor.role !== "admin" && actor.role !== "manager") {
          return json({ error: "forbidden" }, 403);
        }
        if (await hasBlockingMigration(env.DB)) {
          return json({ error: "migration_in_progress" }, 503);
        }

        const parsed = await readJsonLimited(request, 5 * 1024 * 1024);
        if (parsed.error) return json({ error: parsed.error }, parsed.error === "body_too_large" ? 413 : 400);
        const operationId = parsed.value?.operationId;
        if (!isValidDataMutationOperationId(operationId)) {
          return json({ error: "invalid_operation_id" }, 400);
        }
        const operationsValue = parsed.value?.operations;
        if (!Array.isArray(operationsValue) || !operationsValue.length || operationsValue.length > 25) {
          return json({ error: "invalid_mutation_batch" }, 400);
        }
        const operations = operationsValue as DataMutationRequest[];
        const requestDigest = await digestDataMutationRequest(operations);
        const previousReceipt = await env.DB.prepare(
          "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
        ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
        if (previousReceipt) {
          if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
            return json({ error: "operation_id_conflict" }, 409);
          }
          try {
            const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
            return json({ ...previousResponse, replayed: true });
          } catch {
            return json({ error: "invalid_mutation_receipt" }, 500);
          }
        }
        const existingRecords = new Map<string, ExistingDataMutationRecord | null>();

        for (const operation of operations) {
          if (!operation || typeof operation !== "object" ||
              typeof operation.collection !== "string" ||
              typeof operation.recordId !== "string" ||
              !["create", "update", "delete"].includes(String(operation.operation))) {
            return json({ error: "invalid_mutation_operation" }, 400);
          }
          if (operation.collection === "admin_config" && actor.role !== "admin") {
            return json({ error: "forbidden_admin_config_mutation" }, 403);
          }
          const existing = await env.DB.prepare(
            "SELECT payload, updated_at, owner_user_id FROM app_records WHERE collection = ? AND record_id = ?"
          ).bind(operation.collection, operation.recordId).first<ExistingDataMutationRecord>();
          const identity = operation.collection + ":" + operation.recordId;
          if (operation.operation === "create") {
            if (existing) return json({ error: "data_record_already_exists", collection: operation.collection, recordId: operation.recordId }, 409);
            existingRecords.set(identity, null);
            continue;
          }
          if (!existing) return json({ error: "data_record_not_found", collection: operation.collection, recordId: operation.recordId }, 404);
          if (existing.owner_user_id !== null) {
            return json({ error: "data_record_owner_mismatch", collection: operation.collection, recordId: operation.recordId }, 403);
          }
          if (typeof operation.expectedUpdatedAt !== "string" ||
              operation.expectedUpdatedAt !== existing.updated_at) {
            return json({ error: "data_record_version_conflict", collection: operation.collection, recordId: operation.recordId }, 409);
          }
          existingRecords.set(identity, existing);
        }

        const previousVersions = [...existingRecords.values()]
          .filter((record): record is ExistingDataMutationRecord => record !== null)
          .map((record) => Date.parse(record.updated_at))
          .filter((timestamp) => Number.isFinite(timestamp));
        const latestPreviousVersion = previousVersions.length ? Math.max(...previousVersions) : 0;
        const now = new Date(Math.max(Date.now(), latestPreviousVersion + 1)).toISOString();
        const auditIds = operations.map(() => "aud_" + crypto.randomUUID());
        let built: ReturnType<typeof buildGlobalDataMutationStatements>;
        try {
          built = buildGlobalDataMutationStatements(env.DB, { id: actor.id, role: actor.role as "admin" | "manager" }, operations, existingRecords, now, auditIds);
        } catch (error) {
          const code = error instanceof Error ? error.message : "invalid_mutation";
          const status = code.startsWith("FORBIDDEN") ? 403 : 400;
          return json({ error: code.toLowerCase() }, status);
        }

        const responseBody = { results: built.results };
        built.statements.push(env.DB.prepare(
          "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
        ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now));
        built.statements.push(env.DB.prepare(`
          INSERT INTO users (
            id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          )
          SELECT id, username, username_normalized, matricule, matricule_normalized,
            email, email_normalized, full_name, role, account_status, is_primary_admin,
            password_hash, profile_json, created_at, updated_at
          FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
        `).bind());

        try {
          const results = await env.DB.batch(built.statements);
          if (results.some((result) => Boolean(result && typeof result === "object" &&
              "success" in result && (result as { success?: unknown }).success === false))) {
            throw new Error("DATA_MUTATION_BATCH_FAILED");
          }
        } catch (error) {
          const committedReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (committedReceipt) {
            if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          if (await hasBlockingMigration(env.DB)) {
            return json({ error: "migration_in_progress" }, 503);
          }
          const message = error instanceof Error ? error.message : "";
          if (/constraint failed|unique|DATA_MUTATION_BATCH_FAILED/i.test(message)) {
            return json({ error: "data_mutation_conflict", message: "A record changed while this batch was being applied. No mutation was committed." }, 409);
          }
          throw error;
        }

        return json(responseBody);
      }

      if (path.startsWith("/api/access/")) {
        const actor = await currentUser(request, env);
        if (!actor) return json({ error: "authentication_required" }, 401);
        const configurable = [
          "manage:employees", "manage:schedules", "manage:quality",
          "view:objectives_stats", "approve:outings", "export:reports",
        ];
        const adminOnly = () => actor.role === "admin" ? null : json({ error: "forbidden" }, 403);
        if (request.method === "POST" && await hasBlockingMigration(env.DB)) {
          return json({ error: "migration_in_progress" }, 503);
        }

        if (request.method === "GET" && path === "/api/access/me") {
          const permissionRows = actor.role === "supervisor"
            ? await env.DB.prepare(
                "SELECT permission, enabled FROM supervisor_permissions ORDER BY permission"
              ).all<{ permission: string; enabled: number }>()
            : { results: [] as { permission: string; enabled: number }[] };
          const permissions = resolveEffectivePermissions(
            actor.role as "admin" | "manager" | "supervisor" | "employee",
            permissionRows.results ?? [],
          );
          const planning = await env.DB.prepare(
            "SELECT enabled FROM planning_access WHERE user_id = ?"
          ).bind(actor.id).first<{ enabled: number }>();
          return json({
            role: actor.role,
            permissions,
            canAccessPlanning: canAccessPlanning(actor.role as "admin" | "manager" | "supervisor" | "employee", planning?.enabled),
          });
        }

        if (request.method === "GET" && path === "/api/access/supervisor-permissions") {
          const denied = adminOnly();
          if (denied) return denied;
          const rows = await env.DB.prepare("SELECT permission, enabled FROM supervisor_permissions ORDER BY permission")
            .all<{ permission: string; enabled: number }>();
          const stored = rows.results ?? [];
          const defaults = ["manage:employees", "manage:schedules", "manage:quality", "view:objectives_stats", "approve:outings"];
          return json({ allowedOptions: configurable, enabled: stored.length ? stored.filter((row) => row.enabled === 1).map((row) => row.permission) : defaults });
        }

        if (request.method === "POST" && path === "/api/access/supervisor-permissions") {
          const denied = adminOnly();
          if (denied) return denied;
          const body = await readJson(request);
          if (!body || !Array.isArray(body.permissions) ||
              body.permissions.some((p) => typeof p !== "string" || !configurable.includes(p)) ||
              new Set(body.permissions).size !== body.permissions.length) return json({ error: "invalid_permissions" }, 400);
          const operationId = body.operationId;
          if (!isValidDataMutationOperationId(operationId)) return json({ error: "invalid_operation_id" }, 400);
          const enabled = body.permissions as string[];
          const requestDigest = await digestDataMutationRequest([{ permissions: enabled }]);
          const previousReceipt = await env.DB.prepare(
            "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
          ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
          if (previousReceipt) {
            if (previousReceipt.actor_user_id !== actor.id || previousReceipt.request_digest !== requestDigest) {
              return json({ error: "operation_id_conflict" }, 409);
            }
            try {
              const previousResponse = JSON.parse(previousReceipt.response_json) as Record<string, unknown>;
              return json({ ...previousResponse, replayed: true });
            } catch {
              return json({ error: "invalid_mutation_receipt" }, 500);
            }
          }
          const oldRows = await env.DB.prepare("SELECT permission FROM supervisor_permissions WHERE enabled = 1 ORDER BY permission").all<{ permission: string }>();
          const before = (oldRows.results ?? []).map((row) => row.permission);
          const now = new Date().toISOString();
          const responseBody = { ok: true, enabled };
          const statements: D1Statement[] = [
            env.DB.prepare("DELETE FROM supervisor_permissions WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"),
            ...configurable.map((permission) => env.DB.prepare(
              "INSERT INTO supervisor_permissions (permission, enabled, updated_at, updated_by) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
            ).bind(permission, enabled.includes(permission) ? 1 : 0, now, actor.id)),
            env.DB.prepare("INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))")
              .bind("aud_" + hex(crypto.getRandomValues(new Uint8Array(12))), actor.id, "access.supervisor_permissions.update", "permission_set", "supervisor", JSON.stringify(before), JSON.stringify(enabled), now),
            env.DB.prepare(
              "INSERT INTO data_mutation_receipts (operation_id, actor_user_id, request_digest, response_json, created_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
            ).bind(operationId, actor.id, requestDigest, JSON.stringify(responseBody), now),
          ];
          try {
            await env.DB.batch(statements);
          } catch (error) {
            const committedReceipt = await env.DB.prepare(
              "SELECT actor_user_id, request_digest, response_json FROM data_mutation_receipts WHERE operation_id = ?"
            ).bind(operationId).first<{ actor_user_id: string; request_digest: string; response_json: string }>();
            if (committedReceipt) {
              if (committedReceipt.actor_user_id !== actor.id || committedReceipt.request_digest !== requestDigest) {
                return json({ error: "operation_id_conflict" }, 409);
              }
              try {
                const previousResponse = JSON.parse(committedReceipt.response_json) as Record<string, unknown>;
                return json({ ...previousResponse, replayed: true });
              } catch {
                return json({ error: "invalid_mutation_receipt" }, 500);
              }
            }
            if (await hasBlockingMigration(env.DB)) return json({ error: "migration_in_progress" }, 503);
            throw error;
          }
          const applied = await env.DB.prepare("SELECT COUNT(*) AS total FROM supervisor_permissions WHERE updated_at = ? AND updated_by = ?")
            .bind(now, actor.id).first<{ total: number }>();
          if ((applied?.total ?? 0) !== configurable.length) return json({ error: "migration_in_progress" }, 503);
          return json(responseBody);
        }

        if (request.method === "GET" && path === "/api/access/planning") {
          const denied = adminOnly();
          if (denied) return denied;
          const rows = await env.DB.prepare(
            "SELECT u.id, u.full_name AS fullName, u.role, COALESCE(p.enabled, 0) AS enabled FROM users u LEFT JOIN planning_access p ON p.user_id = u.id WHERE u.account_status = 'actif' ORDER BY u.full_name COLLATE NOCASE"
          ).all<{ id: string; fullName: string; role: string; enabled: number }>();
          return json({ users: rows.results ?? [] });
        }

        if (request.method === "POST" && path === "/api/access/planning") {
          const denied = adminOnly();
          if (denied) return denied;
          const body = await readJson(request);
          const userId = typeof body?.userId === "string" ? body.userId : "";
          if (!userId || typeof body?.enabled !== "boolean") return json({ error: "invalid_request" }, 400);
          const target = await env.DB.prepare("SELECT id, account_status FROM users WHERE id = ?").bind(userId)
            .first<{ id: string; account_status: string }>();
          if (!target || target.account_status !== "actif") return json({ error: "user_not_found" }, 404);
          const old = await env.DB.prepare("SELECT enabled FROM planning_access WHERE user_id = ?").bind(userId).first<{ enabled: number }>();
          const now = new Date().toISOString();
          await env.DB.batch([
            env.DB.prepare("INSERT INTO planning_access (user_id, enabled, updated_at, updated_by) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed')) ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))")
              .bind(userId, body.enabled ? 1 : 0, now, actor.id),
            env.DB.prepare("INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM planning_access WHERE user_id = ? AND updated_at = ?) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))")
              .bind(`aud_${hex(crypto.getRandomValues(new Uint8Array(12)))}`, actor.id, "access.planning.update", "user", userId, JSON.stringify({ enabled: old?.enabled === 1 }), JSON.stringify({ enabled: body.enabled }), now, userId, now),
          ]);
          const applied = await env.DB.prepare("SELECT user_id FROM planning_access WHERE user_id = ? AND updated_at = ?").bind(userId, now).first<{ user_id: string }>();
          if (!applied) return json({ error: "migration_in_progress" }, 503);
          return json({ ok: true, userId, enabled: body.enabled });
        }
      }

      return json({ error: "not_found" }, 404);
    } catch (error) {
      console.error("OWTrackers Worker request failed", error);
      return json({ error: "internal_error" }, 500);
    }
  },
};
