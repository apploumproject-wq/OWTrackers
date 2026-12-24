import type { MigrationImportChunk } from "./migration-import-plan";

export interface ImportD1Statement {
  bind(...values: unknown[]): ImportD1Statement;
}

export interface ImportD1Database {
  prepare(query: string): ImportD1Statement;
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

function requiredString(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value;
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
  if (!chunk.records.length || chunk.records.length > 100) throw new Error("INVALID_CHUNK_SIZE");

  const statements: ImportD1Statement[] = [];
  if (chunk.target === "users" && chunk.collection === "users") {
    for (const record of chunk.records) {
      const p = record.payload;
      if (p.id !== record.recordId || p.is_primary_admin !== 0 ||
          typeof p.username !== "string" || typeof p.full_name !== "string" ||
          typeof p.password_hash !== "string" || typeof p.profile_json !== "string") {
        throw new Error("INVALID_USER_IMPORT_RECORD");
      }
      statements.push(db.prepare(
        "INSERT INTO users (id, username, username_normalized, matricule, matricule_normalized, email, email_normalized, full_name, role, account_status, is_primary_admin, password_hash, profile_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)"
      ).bind(
        record.recordId, p.username, p.username_normalized, p.matricule, p.matricule_normalized,
        p.email, p.email_normalized, p.full_name, p.role, p.account_status,
        p.password_hash, p.profile_json, importedAt, importedAt,
      ));
    }
  } else if (chunk.target === "app_records" && APP_COLLECTIONS.has(chunk.collection)) {
    for (const record of chunk.records) {
      statements.push(db.prepare(
        "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).bind(
        chunk.collection, record.recordId, record.ownerUserId,
        JSON.stringify(record.payload), importedAt, importedAt, actorId,
      ));
    }
  } else if (chunk.target === "supervisor_permissions" && chunk.collection === "supervisor_permissions") {
    for (const record of chunk.records) {
      const permission = requiredString(record.payload.permission, "INVALID_PERMISSION");
      if (permission !== record.recordId || typeof record.payload.enabled !== "number" ||
          ![0, 1].includes(record.payload.enabled)) throw new Error("INVALID_PERMISSION_RECORD");
      statements.push(db.prepare(
        "INSERT INTO supervisor_permissions (permission, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?)"
      ).bind(permission, record.payload.enabled, importedAt, actorId));
    }
  } else if (chunk.target === "planning_access" && chunk.collection === "planning_access") {
    for (const record of chunk.records) {
      const userId = requiredString(record.payload.userId, "INVALID_PLANNING_USER");
      if (userId !== record.recordId || userId !== record.ownerUserId || record.payload.enabled !== 1) {
        throw new Error("INVALID_PLANNING_ACCESS_RECORD");
      }
      statements.push(db.prepare(
        "INSERT INTO planning_access (user_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)"
      ).bind(userId, importedAt, actorId));
    }
  } else {
    throw new Error("UNSUPPORTED_IMPORT_TARGET");
  }

  statements.push(db.prepare(
    "INSERT INTO migration_import_chunks (batch_id, chunk_key, received_digest, record_count, imported_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(batchId, chunk.chunkKey, contentDigest, chunk.records.length, importedAt));
  return statements;
}
