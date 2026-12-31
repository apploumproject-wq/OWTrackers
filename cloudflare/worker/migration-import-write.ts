import type { MigrationImportChunk } from "./migration-import-plan";

export interface ImportD1Statement {
  bind(...values: unknown[]): ImportD1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface ImportD1Database {
  prepare(query: string): ImportD1Statement;
  batch(statements: ImportD1Statement[]): Promise<unknown[]>;
}

export type ImportChunkApplyResult = "imported" | "already_imported";

async function findChunkReceipt(
  db: ImportD1Database,
  batchId: string,
  chunkKey: string,
): Promise<{ received_digest: string; record_count: number } | null> {
  return db.prepare(
    "SELECT received_digest, record_count FROM migration_import_chunks WHERE batch_id = ? AND chunk_key = ?"
  ).bind(batchId, chunkKey).first<{ received_digest: string; record_count: number }>();
}

/**
 * Applies a chunk with a durable receipt in the same D1 transactional batch.
 * If two requests race, the unique receipt key lets one win; the loser checks
 * the committed receipt and treats an identical chunk as already imported.
 * D1 batch atomicity is required: records and receipt must commit or roll back
 * together. The caller must separately verify the batch is still resumable.
 */
export async function applyImportChunkIdempotently(
  db: ImportD1Database,
  batchId: string,
  chunk: MigrationImportChunk,
  contentDigest: string,
  actorId: string,
  importedAt: string,
): Promise<ImportChunkApplyResult> {
  const statements = buildImportChunkStatements(db, batchId, chunk, contentDigest, actorId, importedAt);
  const existing = await findChunkReceipt(db, batchId, chunk.chunkKey);
  if (existing) {
    if (existing.received_digest === contentDigest && existing.record_count === chunk.records.length) {
      return "already_imported";
    }
    throw new Error("CHUNK_RECEIPT_CONFLICT");
  }

  try {
    const results = await db.batch(statements);
    if (results.some((result) => Boolean(result && typeof result === "object" &&
        "success" in result && (result as { success?: unknown }).success === false))) {
      throw new Error("IMPORT_BATCH_REPORTED_FAILURE");
    }
    const committed = await findChunkReceipt(db, batchId, chunk.chunkKey);
    if (!committed) throw new Error("IMPORT_BATCH_NOT_ACTIVE");
    if (committed.received_digest !== contentDigest || committed.record_count !== chunk.records.length) {
      throw new Error("CHUNK_RECEIPT_CONFLICT");
    }
    return "imported";
  } catch (error) {
    // A concurrent identical request may have won the unique receipt race.
    const committed = await findChunkReceipt(db, batchId, chunk.chunkKey);
    if (committed && committed.received_digest === contentDigest &&
        committed.record_count === chunk.records.length) {
      return "already_imported";
    }
    if (committed) throw new Error("CHUNK_RECEIPT_CONFLICT");
    throw error;
  }
}

const APP_COLLECTIONS = new Set([
  "schedules", "outing_requests", "companies", "tasks", "teams", "reference_times",
  "objectives", "quality_criteria", "quality_records", "correction_requests",
  "legacy_audit_logs", "projects", "form_templates", "leaves", "planning_manual_rows",
  "activities", "shift_states",
  // These global objects are explicitly normalized by migration-import-plan.ts
  // into stable rows before reaching this generic INSERT-only writer.
  "admin_config", "company_task_map", "planning_day_counts",
]);

// Keep this allowlist aligned with access-control.ts and migration-import-plan.ts.
// The writer revalidates it independently; it must not trust a prepared chunk.
const SUPERVISOR_PERMISSIONS = new Set([
  "manage:employees", "manage:schedules", "manage:quality",
  "view:objectives_stats", "approve:outings", "export:reports",
]);

function requiredString(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value;
}

function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function validPasswordHash(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split("$");
  if (parts.length === 2) {
    return /^[a-f0-9]{32}$/i.test(parts[0]) && /^[a-f0-9]{64}$/i.test(parts[1]);
  }
  return parts.length === 4 && parts[0] === "pbkdf2" &&
    /^\d+$/.test(parts[1]) && Number(parts[1]) >= 100000 && Number(parts[1]) <= 1000000 &&
    /^[A-Za-z0-9+/]{22}==$/.test(parts[2]) && /^[A-Za-z0-9+/]{43}=$/.test(parts[3]);
}

function validOptionalIdentifier(value: unknown, normalized: unknown): boolean {
  if (value === null) return normalized === null;
  return typeof value === "string" && Boolean(value.trim()) &&
    normalized === value.trim().toLowerCase();
}

function validateAppRecord(collection: string, record: MigrationImportChunk["records"][number]): void {
  const payload = record.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      typeof record.recordId !== "string" || !record.recordId.trim() ||
      (record.ownerUserId !== null && (typeof record.ownerUserId !== "string" || !record.ownerUserId.trim()))) {
    throw new Error("INVALID_APP_RECORD");
  }

  if (collection === "shift_states") {
    if (record.recordId !== record.ownerUserId || payload.userId !== record.ownerUserId) {
      throw new Error("INVALID_APP_RECORD_OWNER");
    }
    return;
  }

  if (collection === "schedules") {
    if (payload.userId !== record.recordId) throw new Error("INVALID_APP_RECORD_ID");
  } else if (payload.id !== record.recordId) {
    throw new Error("INVALID_APP_RECORD_ID");
  }

  let expectedOwner: unknown = null;
  if (["schedules", "outing_requests", "activities"].includes(collection)) expectedOwner = payload.userId;
  else if (["quality_records", "correction_requests", "leaves"].includes(collection)) expectedOwner = payload.employeeId;
  else if (collection === "objectives" && payload.scopeType === "employee") expectedOwner = payload.scopeId;

  if ((expectedOwner ?? null) !== record.ownerUserId) throw new Error("INVALID_APP_RECORD_OWNER");
}

/**
 * Builds INSERT-only statements for one import chunk. The caller must submit
 * the returned statements together with D1Database.batch(): the receipt is
 * deliberately last so a failed record insert cannot acknowledge the chunk.
 *
 * No UPSERT/REPLACE is used: a pre-existing key is a conflict, never overwritten.
 */
export function buildImportChunkStatements(
  db: ImportD1Database,
  batchId: string,
  chunk: MigrationImportChunk,
  contentDigest: string,
  actorId: string,
  importedAt: string,
): ImportD1Statement[] {
  requiredString(batchId, "INVALID_BATCH_ID");
  requiredString(actorId, "INVALID_ACTOR_ID");
  if (!/^[a-f0-9]{64}$/.test(contentDigest)) throw new Error("INVALID_CHUNK_DIGEST");
  if (!Number.isSafeInteger(chunk.chunkIndex) || chunk.chunkIndex < 0 ||
      chunk.chunkKey !== `${chunk.target}:${chunk.collection}:${chunk.chunkIndex}`) {
    throw new Error("INVALID_CHUNK_IDENTITY");
  }
  if (!validTimestamp(importedAt)) throw new Error("INVALID_IMPORT_TIMESTAMP");
  if (!chunk.records.length || chunk.records.length > 100) throw new Error("INVALID_CHUNK_SIZE");

  const statements: ImportD1Statement[] = [];
  if (chunk.target === "users" && chunk.collection === "users") {
    for (const record of chunk.records) {
      const p = record.payload;
      let profile: unknown = null;
      try { profile = JSON.parse(String(p.profile_json)); } catch { /* rejected below */ }
      if (p.id !== record.recordId || record.ownerUserId !== null || p.is_primary_admin !== 0 ||
          typeof p.username !== "string" || p.username.trim().length < 2 || /\s/.test(p.username) ||
          p.username_normalized !== p.username.trim().toLowerCase() ||
          !validOptionalIdentifier(p.matricule, p.matricule_normalized) ||
          !validOptionalIdentifier(p.email, p.email_normalized) ||
          typeof p.full_name !== "string" || p.full_name.trim().length < 2 ||
          !["admin", "manager", "supervisor", "employee"].includes(String(p.role)) ||
          !["actif", "desactive", "archive"].includes(String(p.account_status)) ||
          !validPasswordHash(p.password_hash) ||
          !profile || typeof profile !== "object" || Array.isArray(profile)) {
        throw new Error("INVALID_USER_IMPORT_RECORD");
      }
      statements.push(db.prepare(
        "INSERT INTO users (id, username, username_normalized, matricule, matricule_normalized, email, email_normalized, full_name, role, account_status, is_primary_admin, password_hash, profile_json, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status IN ('running', 'failed'))"
      ).bind(
        record.recordId, p.username, p.username_normalized, p.matricule, p.matricule_normalized,
        p.email, p.email_normalized, p.full_name, p.role, p.account_status,
        p.password_hash, p.profile_json, importedAt, importedAt, batchId,
      ));
    }
  } else if (chunk.target === "app_records" && APP_COLLECTIONS.has(chunk.collection)) {
    for (const record of chunk.records) {
      validateAppRecord(chunk.collection, record);
      statements.push(db.prepare(
        "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status IN ('running', 'failed'))"
      ).bind(
        chunk.collection, record.recordId, record.ownerUserId,
        JSON.stringify(record.payload), importedAt, importedAt, actorId, batchId,
      ));
    }
  } else if (chunk.target === "supervisor_permissions" && chunk.collection === "supervisor_permissions") {
    for (const record of chunk.records) {
      const permission = requiredString(record.payload.permission, "INVALID_PERMISSION");
      if (!SUPERVISOR_PERMISSIONS.has(permission) || permission !== record.recordId ||
          typeof record.payload.enabled !== "number" || ![0, 1].includes(record.payload.enabled)) {
        throw new Error("INVALID_PERMISSION_RECORD");
      }
      statements.push(db.prepare(
        "INSERT INTO supervisor_permissions (permission, enabled, updated_at, updated_by) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status IN ('running', 'failed'))"
      ).bind(permission, record.payload.enabled, importedAt, actorId, batchId));
    }
  } else if (chunk.target === "planning_access" && chunk.collection === "planning_access") {
    for (const record of chunk.records) {
      const userId = requiredString(record.payload.userId, "INVALID_PLANNING_USER");
      if (userId !== record.recordId || userId !== record.ownerUserId || record.payload.enabled !== 1) {
        throw new Error("INVALID_PLANNING_ACCESS_RECORD");
      }
      statements.push(db.prepare(
        "INSERT INTO planning_access (user_id, enabled, updated_at, updated_by) SELECT ?, 1, ?, ? WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status IN ('running', 'failed'))"
      ).bind(userId, importedAt, actorId, batchId));
    }
  } else {
    throw new Error("UNSUPPORTED_IMPORT_TARGET");
  }

  statements.push(db.prepare(
    "INSERT INTO migration_import_chunks (batch_id, chunk_key, received_digest, record_count, imported_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status IN ('running', 'failed'))"
  ).bind(batchId, chunk.chunkKey, contentDigest, chunk.records.length, importedAt, batchId));
  return statements;
}
