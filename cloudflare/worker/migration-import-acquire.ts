import type { MigrationImportManifest } from "./migration-import-manifest";

export interface AcquireStatement {
  bind(...values: unknown[]): AcquireStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface AcquireResult {
  success?: boolean;
  meta?: { changes?: number };
}

export interface AcquireDatabase {
  prepare(query: string): AcquireStatement;
  batch(statements: AcquireStatement[]): Promise<AcquireResult[]>;
}

export interface MigrationBatchRequest {
  batchId: string;
  sourceLabel: string;
  sourceDigest: string;
  startedBy: string;
  summary: Record<string, unknown>;
  manifest: MigrationImportManifest;
  userMapping: Record<string, string>;
  primaryAdminSourceId: string;
  primaryAdminTargetId: string;
  createdAt: string;
}

export type MigrationBatchAcquireResult =
  | { status: "created"; batchId: string }
  | { status: "existing"; batchId: string; batchStatus: "running" | "failed" | "completed" };

/**
 * Atomically reserves the single active migration slot and persists its
 * manifest/mapping metadata. D1 batch() is required to execute both inserts
 * as one transaction. Ordinary writes use matching NOT EXISTS predicates;
 * SQLite transaction serialization ensures either the admin write commits
 * first or this running batch becomes visible first.
 */
export async function acquireMigrationBatch(
  db: AcquireDatabase,
  request: MigrationBatchRequest,
): Promise<MigrationBatchAcquireResult> {
  const required = [
    request.batchId, request.sourceLabel, request.startedBy,
    request.primaryAdminSourceId, request.primaryAdminTargetId,
  ];
  if (required.some((value) => typeof value !== "string" || !value.trim()) ||
      !/^[a-f0-9]{64}$/.test(request.sourceDigest) ||
      request.manifest.sourceDigest !== request.sourceDigest ||
      request.manifest.schemaVersion !== 1 ||
      !Number.isSafeInteger(request.manifest.totalRecordCount) ||
      request.manifest.totalRecordCount < 0 ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(request.createdAt) ||
      new Date(request.createdAt).toISOString() !== request.createdAt) {
    throw new Error("INVALID_MIGRATION_BATCH_REQUEST");
  }

  const existing = await db.prepare(
    "SELECT b.id, b.status, s.batch_id FROM migration_batches b JOIN migration_import_state s ON s.batch_id = b.id WHERE b.source_digest = ? AND b.status <> 'rolled_back' LIMIT 1",
  ).bind(request.sourceDigest).first<{ id: string; status: string; batch_id: string }>();
  if (existing) {
    if (!["running", "failed", "completed"].includes(existing.status)) {
      throw new Error("INVALID_EXISTING_MIGRATION_STATUS");
    }
    return {
      status: "existing",
      batchId: existing.id,
      batchStatus: existing.status as "running" | "failed" | "completed",
    };
  }

  const summaryJson = JSON.stringify(request.summary);
  const manifestJson = JSON.stringify(request.manifest);
  const mappingJson = JSON.stringify(request.userMapping);
  try {
    const results = await db.batch([
      db.prepare(
        "INSERT INTO migration_batches (id, source_label, started_by, status, summary_json, created_at, source_digest) SELECT ?, ?, ?, 'running', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed')) AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE source_digest = ? AND status <> 'rolled_back')",
      ).bind(
        request.batchId, request.sourceLabel, request.startedBy, summaryJson,
        request.createdAt, request.sourceDigest, request.sourceDigest,
      ),
      db.prepare(
        "INSERT INTO migration_import_state (batch_id, source_digest, manifest_json, user_mapping_json, primary_admin_source_id, primary_admin_target_id, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM migration_batches WHERE id = ? AND status = 'running' AND source_digest = ?)",
      ).bind(
        request.batchId, request.sourceDigest, manifestJson, mappingJson,
        request.primaryAdminSourceId, request.primaryAdminTargetId, request.createdAt,
        request.batchId, request.sourceDigest,
      ),
    ]);
    if (results.some((result) => result.success === false)) {
      throw new Error("MIGRATION_BATCH_ACQUIRE_FAILED");
    }
  } catch (error) {
    const winner = await db.prepare(
      "SELECT b.id, b.status, s.batch_id FROM migration_batches b JOIN migration_import_state s ON s.batch_id = b.id WHERE b.source_digest = ? AND b.status <> 'rolled_back' LIMIT 1",
    ).bind(request.sourceDigest).first<{ id: string; status: string; batch_id: string }>();
    if (winner && ["running", "failed", "completed"].includes(winner.status)) {
      return {
        status: "existing",
        batchId: winner.id,
        batchStatus: winner.status as "running" | "failed" | "completed",
      };
    }
    throw error;
  }

  const created = await db.prepare(
    "SELECT b.id, b.status, s.batch_id FROM migration_batches b LEFT JOIN migration_import_state s ON s.batch_id = b.id WHERE b.id = ? AND b.source_digest = ?",
  ).bind(request.batchId, request.sourceDigest)
    .first<{ id: string; status: string; batch_id: string | null }>();
  if (!created || created.status !== "running" || created.batch_id !== request.batchId) {
    const winner = await db.prepare(
      "SELECT b.id, b.status, s.batch_id FROM migration_batches b JOIN migration_import_state s ON s.batch_id = b.id WHERE b.source_digest = ? AND b.status <> 'rolled_back' LIMIT 1",
    ).bind(request.sourceDigest).first<{ id: string; status: string; batch_id: string }>();
    if (winner && ["running", "failed", "completed"].includes(winner.status)) {
      return {
        status: "existing",
        batchId: winner.id,
        batchStatus: winner.status as "running" | "failed" | "completed",
      };
    }
    throw new Error("MIGRATION_BATCH_ACQUIRE_NOT_COMMITTED");
  }
  return { status: "created", batchId: request.batchId };
}
