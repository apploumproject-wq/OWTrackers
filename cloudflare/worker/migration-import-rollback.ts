import type { MigrationImportTarget } from "./migration-import-plan";

export interface RollbackStatement {
  bind(...values: unknown[]): RollbackStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface RollbackDatabase {
  prepare(query: string): RollbackStatement;
  batch(statements: RollbackStatement[]): Promise<Array<{ success?: boolean }>>;
}

export interface RollbackReceipt {
  chunk_key: string;
  received_digest: string;
  record_count: number;
  imported_at: string;
}

export interface RollbackRecord {
  chunkKey: string;
  target: MigrationImportTarget;
  collection: string;
  recordId: string;
  ownerUserId: string | null;
  payload: Record<string, unknown>;
  importedAt: string;
}

export type MigrationRollbackResult =
  | { status: "rolled_back"; alreadyRolledBack: boolean }
  | { status: "not_found" }
  | { status: "not_rollbackable"; batchStatus: string };

function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function jsonRows(records: RollbackRecord[], target: MigrationImportTarget): string {
  return JSON.stringify(records.filter((record) => record.target === target).map((record) => {
    if (target === "users") {
      const p = record.payload;
      return {
        id: record.recordId,
        username: p.username,
        username_normalized: p.username_normalized,
        matricule: p.matricule,
        matricule_normalized: p.matricule_normalized,
        email: p.email,
        email_normalized: p.email_normalized,
        full_name: p.full_name,
        role: p.role,
        account_status: p.account_status,
        password_hash: p.password_hash,
        profile_json: p.profile_json,
        imported_at: record.importedAt,
      };
    }
    if (target === "app_records") {
      return {
        collection: record.collection,
        record_id: record.recordId,
        owner_user_id: record.ownerUserId,
        payload_json: JSON.stringify(record.payload),
        imported_at: record.importedAt,
      };
    }
    return {
      record_id: record.recordId,
      enabled: record.payload.enabled,
      imported_at: record.importedAt,
    };
  }));
}

/**
 * Atomically removes only rows whose complete stored state still matches the
 * original imported chunk. A duplicate-key assertion deliberately aborts the
 * entire D1 batch if any receipt or imported row is missing or has changed.
 */
export async function rollbackMigrationBatch(
  db: RollbackDatabase,
  batchId: string,
  importedById: string,
  rollbackActorId: string,
  receipts: RollbackReceipt[],
  records: RollbackRecord[],
  rolledBackAt: string,
): Promise<MigrationRollbackResult> {
  if (!batchId.trim() || !importedById.trim() || !rollbackActorId.trim() || !validTimestamp(rolledBackAt)) {
    throw new Error("INVALID_MIGRATION_ROLLBACK_REQUEST");
  }

  const batch = await db.prepare(
    "SELECT status FROM migration_batches WHERE id = ?",
  ).bind(batchId).first<{ status: string }>();
  if (!batch) return { status: "not_found" };
  if (batch.status === "rolled_back") return { status: "rolled_back", alreadyRolledBack: true };
  if (!["running", "failed", "completed"].includes(batch.status)) {
    return { status: "not_rollbackable", batchStatus: batch.status };
  }

  const receiptKeys = new Set<string>();
  const receiptJson = receipts.map((receipt) => {
    if (!receipt.chunk_key.trim() || receiptKeys.has(receipt.chunk_key) ||
        !/^[a-f0-9]{64}$/.test(receipt.received_digest) ||
        !Number.isSafeInteger(receipt.record_count) || receipt.record_count < 1 ||
        !validTimestamp(receipt.imported_at)) {
      throw new Error("INVALID_MIGRATION_ROLLBACK_RECEIPTS");
    }
    receiptKeys.add(receipt.chunk_key);
    return {
      chunkKey: receipt.chunk_key,
      receivedDigest: receipt.received_digest,
      recordCount: receipt.record_count,
      importedAt: receipt.imported_at,
    };
  });

  const countsByChunk = new Map<string, number>();
  const receiptByKey = new Map(receipts.map((receipt) => [receipt.chunk_key, receipt]));
  for (const record of records) {
    const receipt = receiptByKey.get(record.chunkKey);
    if (!receiptKeys.has(record.chunkKey) || !receipt || record.importedAt !== receipt.imported_at ||
        !record.recordId.trim() || !validTimestamp(record.importedAt) ||
        (record.ownerUserId !== null && !record.ownerUserId.trim())) {
      throw new Error("INVALID_MIGRATION_ROLLBACK_RECORDS");
    }
    countsByChunk.set(record.chunkKey, (countsByChunk.get(record.chunkKey) ?? 0) + 1);
  }
  for (const receipt of receipts) {
    if (countsByChunk.get(receipt.chunk_key) !== receipt.record_count) {
      throw new Error("MIGRATION_ROLLBACK_RECORD_COUNT_MISMATCH");
    }
  }
  if (records.some((record) => !["users", "app_records", "supervisor_permissions", "planning_access"].includes(record.target))) {
    throw new Error("UNSUPPORTED_MIGRATION_ROLLBACK_TARGET");
  }

  const receiptsJson = JSON.stringify(receiptJson);
  const appJson = jsonRows(records, "app_records");
  const usersJson = jsonRows(records, "users");
  const permissionsJson = jsonRows(records, "supervisor_permissions");
  const planningJson = jsonRows(records, "planning_access");
  const appCount = records.filter((record) => record.target === "app_records").length;
  const usersCount = records.filter((record) => record.target === "users").length;
  const permissionsCount = records.filter((record) => record.target === "supervisor_permissions").length;
  const planningCount = records.filter((record) => record.target === "planning_access").length;

  const statements: RollbackStatement[] = [
    db.prepare(
      `INSERT INTO migration_batches (id, source_label, started_by, status, summary_json, created_at, completed_at, source_digest)
       SELECT b.id, b.source_label, b.started_by, b.status, b.summary_json, b.created_at, b.completed_at, b.source_digest
       FROM migration_batches b
       WHERE b.id = ? AND b.status IN ('running', 'failed', 'completed')
         AND (
           (SELECT COUNT(*) FROM migration_import_chunks c WHERE c.batch_id = b.id) <> json_array_length(?)
           OR EXISTS (
             SELECT 1 FROM json_each(?) expected
             LEFT JOIN migration_import_chunks actual
               ON actual.batch_id = b.id
              AND actual.chunk_key = json_extract(expected.value, '$.chunkKey')
             WHERE actual.chunk_key IS NULL
                OR actual.received_digest <> json_extract(expected.value, '$.receivedDigest')
                OR actual.record_count <> json_extract(expected.value, '$.recordCount')
                OR actual.imported_at <> json_extract(expected.value, '$.importedAt')
           )
           OR (SELECT COUNT(*) FROM app_records a JOIN json_each(?) e
                 ON a.collection = json_extract(e.value, '$.collection')
                AND a.record_id = json_extract(e.value, '$.record_id')
               WHERE a.owner_user_id IS json_extract(e.value, '$.owner_user_id')
                 AND a.payload = json_extract(e.value, '$.payload_json')
                 AND a.created_at = json_extract(e.value, '$.imported_at')
                 AND a.updated_at = json_extract(e.value, '$.imported_at')
                 AND a.updated_by = ?) <> ?
           OR (SELECT COUNT(*) FROM users u JOIN json_each(?) e
                 ON u.id = json_extract(e.value, '$.id')
               WHERE u.username IS json_extract(e.value, '$.username')
                 AND u.username_normalized IS json_extract(e.value, '$.username_normalized')
                 AND u.matricule IS json_extract(e.value, '$.matricule')
                 AND u.matricule_normalized IS json_extract(e.value, '$.matricule_normalized')
                 AND u.email IS json_extract(e.value, '$.email')
                 AND u.email_normalized IS json_extract(e.value, '$.email_normalized')
                 AND u.full_name = json_extract(e.value, '$.full_name')
                 AND u.role = json_extract(e.value, '$.role')
                 AND u.account_status = json_extract(e.value, '$.account_status')
                 AND u.is_primary_admin = 0
                 AND u.password_hash = json_extract(e.value, '$.password_hash')
                 AND u.profile_json = json_extract(e.value, '$.profile_json')
                 AND u.created_at = json_extract(e.value, '$.imported_at')
                 AND u.updated_at = json_extract(e.value, '$.imported_at')) <> ?
           OR (SELECT COUNT(*) FROM supervisor_permissions p JOIN json_each(?) e
                 ON p.permission = json_extract(e.value, '$.record_id')
               WHERE p.enabled = json_extract(e.value, '$.enabled')
                 AND p.updated_at = json_extract(e.value, '$.imported_at')
                 AND p.updated_by = ?) <> ?
           OR (SELECT COUNT(*) FROM planning_access p JOIN json_each(?) e
                 ON p.user_id = json_extract(e.value, '$.record_id')
               WHERE p.enabled = json_extract(e.value, '$.enabled')
                 AND p.updated_at = json_extract(e.value, '$.imported_at')
                 AND p.updated_by = ?) <> ?
           OR EXISTS (
             SELECT 1 FROM app_records a
             WHERE (a.owner_user_id IN (SELECT json_extract(value, '$.id') FROM json_each(?))
                 OR a.updated_by IN (SELECT json_extract(value, '$.id') FROM json_each(?)))
               AND NOT EXISTS (
                 SELECT 1 FROM json_each(?) e
                 WHERE a.collection = json_extract(e.value, '$.collection')
                   AND a.record_id = json_extract(e.value, '$.record_id')
                   AND a.owner_user_id IS json_extract(e.value, '$.owner_user_id')
                   AND a.payload = json_extract(e.value, '$.payload_json')
                   AND a.created_at = json_extract(e.value, '$.imported_at')
                   AND a.updated_at = json_extract(e.value, '$.imported_at')
                   AND a.updated_by = ?
               )
           )
           OR EXISTS (SELECT 1 FROM audit_logs a WHERE a.actor_user_id IN (SELECT json_extract(value, '$.id') FROM json_each(?)))
           OR EXISTS (SELECT 1 FROM planning_access p WHERE p.updated_by IN (SELECT json_extract(value, '$.id') FROM json_each(?)))
           OR EXISTS (SELECT 1 FROM supervisor_permissions p WHERE p.updated_by IN (SELECT json_extract(value, '$.id') FROM json_each(?)))
           OR EXISTS (
             SELECT 1 FROM app_records a, json_tree(a.payload) node
             JOIN json_each(?) imported ON node.value = json_extract(imported.value, '$.id')
             WHERE NOT EXISTS (
               SELECT 1 FROM json_each(?) expected
               WHERE a.collection = json_extract(expected.value, '$.collection')
                 AND a.record_id = json_extract(expected.value, '$.record_id')
                 AND a.owner_user_id IS json_extract(expected.value, '$.owner_user_id')
                 AND a.payload = json_extract(expected.value, '$.payload_json')
                 AND a.created_at = json_extract(expected.value, '$.imported_at')
                 AND a.updated_at = json_extract(expected.value, '$.imported_at')
                 AND a.updated_by = ?
             )
           )
           OR EXISTS (
             SELECT 1 FROM users u, json_tree(u.profile_json) node
             JOIN json_each(?) imported ON node.value = json_extract(imported.value, '$.id')
             WHERE u.id NOT IN (SELECT json_extract(value, '$.id') FROM json_each(?))
           )
         )`,
    ).bind(
      batchId, receiptsJson, receiptsJson, appJson, importedById, appCount,
      usersJson, usersCount, permissionsJson, importedById, permissionsCount,
      planningJson, importedById, planningCount,
      usersJson, usersJson, appJson, importedById,
      usersJson, usersJson, usersJson,
      usersJson, appJson, importedById, usersJson, usersJson,
    ),
    db.prepare(
      `DELETE FROM app_records
       WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status IN ('running', 'failed', 'completed'))
         AND EXISTS (
           SELECT 1 FROM json_each(?) e
           WHERE app_records.collection = json_extract(e.value, '$.collection')
             AND app_records.record_id = json_extract(e.value, '$.record_id')
             AND app_records.owner_user_id IS json_extract(e.value, '$.owner_user_id')
             AND app_records.payload = json_extract(e.value, '$.payload_json')
             AND app_records.created_at = json_extract(e.value, '$.imported_at')
             AND app_records.updated_at = json_extract(e.value, '$.imported_at')
             AND app_records.updated_by = ?
         )`,
    ).bind(batchId, appJson, importedById),
    db.prepare(
      `DELETE FROM planning_access
       WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status IN ('running', 'failed', 'completed'))
         AND EXISTS (
           SELECT 1 FROM json_each(?) e
           WHERE planning_access.user_id = json_extract(e.value, '$.record_id')
             AND planning_access.enabled = json_extract(e.value, '$.enabled')
             AND planning_access.updated_at = json_extract(e.value, '$.imported_at')
             AND planning_access.updated_by = ?
         )`,
    ).bind(batchId, planningJson, importedById),
    db.prepare(
      `DELETE FROM supervisor_permissions
       WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status IN ('running', 'failed', 'completed'))
         AND EXISTS (
           SELECT 1 FROM json_each(?) e
           WHERE supervisor_permissions.permission = json_extract(e.value, '$.record_id')
             AND supervisor_permissions.enabled = json_extract(e.value, '$.enabled')
             AND supervisor_permissions.updated_at = json_extract(e.value, '$.imported_at')
             AND supervisor_permissions.updated_by = ?
         )`,
    ).bind(batchId, permissionsJson, importedById),
    db.prepare(
      `DELETE FROM users
       WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status IN ('running', 'failed', 'completed'))
         AND EXISTS (
           SELECT 1 FROM json_each(?) e
           WHERE users.id = json_extract(e.value, '$.id')
             AND users.username IS json_extract(e.value, '$.username')
             AND users.username_normalized IS json_extract(e.value, '$.username_normalized')
             AND users.matricule IS json_extract(e.value, '$.matricule')
             AND users.matricule_normalized IS json_extract(e.value, '$.matricule_normalized')
             AND users.email IS json_extract(e.value, '$.email')
             AND users.email_normalized IS json_extract(e.value, '$.email_normalized')
             AND users.full_name = json_extract(e.value, '$.full_name')
             AND users.role = json_extract(e.value, '$.role')
             AND users.account_status = json_extract(e.value, '$.account_status')
             AND users.is_primary_admin = 0
             AND users.password_hash = json_extract(e.value, '$.password_hash')
             AND users.profile_json = json_extract(e.value, '$.profile_json')
             AND users.created_at = json_extract(e.value, '$.imported_at')
             AND users.updated_at = json_extract(e.value, '$.imported_at')
         )`,
    ).bind(batchId, usersJson),
    db.prepare(
      "UPDATE migration_batches SET status = 'rolled_back' WHERE id = ? AND status IN ('running', 'failed', 'completed')",
    ).bind(batchId),
    db.prepare(
      "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, after_json, created_at) SELECT ?, ?, 'migration.rollback', 'migration_batch', ?, ?, ? WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status = 'rolled_back') AND NOT EXISTS (SELECT 1 FROM audit_logs WHERE action = 'migration.rollback' AND target_id = ?)",
    ).bind(
      "aud_" + batchId.slice(0, 32), rollbackActorId, batchId,
      JSON.stringify({ status: "rolled_back", receiptCount: receipts.length, recordCount: records.length }),
      rolledBackAt, batchId, batchId,
    ),
  ];

  const results = await db.batch(statements);
  if (results.some((result) => result.success === false)) {
    throw new Error("MIGRATION_ROLLBACK_BATCH_FAILED");
  }
  const final = await db.prepare(
    "SELECT status FROM migration_batches WHERE id = ?",
  ).bind(batchId).first<{ status: string }>();
  if (!final) return { status: "not_found" };
  if (final.status !== "rolled_back") throw new Error("MIGRATION_ROLLBACK_NOT_COMMITTED");
  return { status: "rolled_back", alreadyRolledBack: false };
}
