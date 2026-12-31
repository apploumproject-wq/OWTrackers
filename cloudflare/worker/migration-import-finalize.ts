export interface FinalizeStatement {
  bind(...values: unknown[]): FinalizeStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface FinalizeDatabase {
  prepare(query: string): FinalizeStatement;
}

interface StoredImportState {
  status: string;
  source_digest: string;
  manifest_json: string;
}

interface ManifestChunk {
  chunkKey: string;
  recordCount: number;
  contentDigest: string;
}

interface StoredManifest {
  schemaVersion: number;
  sourceDigest: string;
  totalRecordCount: number;
  chunks: ManifestChunk[];
}

export type MigrationFinalizeResult =
  | { status: "completed"; alreadyCompleted: boolean }
  | { status: "incomplete"; missingOrInvalidChunks: number }
  | { status: "not_found" }
  | { status: "not_resumable"; batchStatus: string };

/**
 * Completes an import only when every manifest chunk has one matching durable
 * receipt and there are no extra receipts. The conditional UPDATE is a single
 * SQLite statement, so a concurrent chunk write or rollback cannot slip
 * between validation and the terminal status transition.
 */
export async function finalizeMigrationBatch(
  db: FinalizeDatabase,
  batchId: string,
  completedAt: string,
): Promise<MigrationFinalizeResult> {
  if (typeof batchId !== "string" || !batchId.trim() ||
      typeof completedAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(completedAt) ||
      !Number.isFinite(Date.parse(completedAt)) ||
      new Date(completedAt).toISOString() !== completedAt) {
    throw new Error("INVALID_MIGRATION_FINALIZE_REQUEST");
  }

  const stored = await db.prepare(
    "SELECT b.status, b.source_digest, s.manifest_json FROM migration_batches b LEFT JOIN migration_import_state s ON s.batch_id = b.id WHERE b.id = ?",
  ).bind(batchId).first<StoredImportState>();
  if (!stored) return { status: "not_found" };
  if (stored.status === "completed") return { status: "completed", alreadyCompleted: true };
  if (stored.status !== "running" && stored.status !== "failed") {
    return { status: "not_resumable", batchStatus: stored.status };
  }

  let manifest: StoredManifest;
  try {
    manifest = JSON.parse(stored.manifest_json) as StoredManifest;
  } catch {
    throw new Error("INVALID_STORED_MIGRATION_MANIFEST");
  }
  if (!manifest || manifest.schemaVersion !== 1 ||
      !/^[a-f0-9]{64}$/.test(manifest.sourceDigest) ||
      !Number.isSafeInteger(manifest.totalRecordCount) || manifest.totalRecordCount < 0 ||
      !Array.isArray(manifest.chunks)) {
    throw new Error("INVALID_STORED_MIGRATION_MANIFEST");
  }

  const seen = new Set<string>();
  let expectedRecords = 0;
  for (const chunk of manifest.chunks) {
    if (!chunk || typeof chunk.chunkKey !== "string" || !chunk.chunkKey.trim() ||
        seen.has(chunk.chunkKey) ||
        !Number.isSafeInteger(chunk.recordCount) || chunk.recordCount < 1 ||
        !/^[a-f0-9]{64}$/.test(chunk.contentDigest)) {
      throw new Error("INVALID_STORED_MIGRATION_MANIFEST");
    }
    seen.add(chunk.chunkKey);
    expectedRecords += chunk.recordCount;
    if (!Number.isSafeInteger(expectedRecords)) throw new Error("INVALID_STORED_MIGRATION_MANIFEST");
  }
  if (manifest.sourceDigest !== stored.source_digest) throw new Error("INVALID_STORED_MIGRATION_MANIFEST");
  if (expectedRecords !== manifest.totalRecordCount) {
    throw new Error("INVALID_STORED_MIGRATION_MANIFEST");
  }

  const update = await db.prepare(
    `UPDATE migration_batches
       SET status = 'completed', completed_at = ?
     WHERE id = ? AND status IN ('running', 'failed')
       AND EXISTS (
         SELECT 1 FROM migration_import_state s
         WHERE s.batch_id = migration_batches.id
           AND json_valid(s.manifest_json)
           AND s.source_digest = ?
           AND CAST(json_extract(s.manifest_json, '$.totalRecordCount') AS INTEGER) =
               (SELECT COALESCE(SUM(record_count), 0) FROM migration_import_chunks c
                WHERE c.batch_id = migration_batches.id)
           AND (SELECT COUNT(*) FROM migration_import_chunks c
                WHERE c.batch_id = migration_batches.id) =
               json_array_length(json_extract(s.manifest_json, '$.chunks'))
           AND NOT EXISTS (
             SELECT 1
             FROM json_each(s.manifest_json, '$.chunks') expected
             LEFT JOIN migration_import_chunks actual
               ON actual.batch_id = migration_batches.id
              AND actual.chunk_key = json_extract(expected.value, '$.chunkKey')
             WHERE actual.chunk_key IS NULL
                OR actual.received_digest <> json_extract(expected.value, '$.contentDigest')
                OR actual.record_count <> json_extract(expected.value, '$.recordCount')
           )
       )`,
  ).bind(completedAt, batchId, manifest.sourceDigest).run();

  if (!update.success) throw new Error("MIGRATION_FINALIZE_UPDATE_FAILED");
  if ((update.meta?.changes ?? 0) > 0) return { status: "completed", alreadyCompleted: false };

  const current = await db.prepare(
    "SELECT status FROM migration_batches WHERE id = ?",
  ).bind(batchId).first<{ status: string }>();
  if (!current) return { status: "not_found" };
  if (current.status === "completed") return { status: "completed", alreadyCompleted: true };
  if (current.status !== "running" && current.status !== "failed") {
    return { status: "not_resumable", batchStatus: current.status };
  }

  const receiptRows = await db.prepare(
    "SELECT chunk_key, received_digest, record_count FROM migration_import_chunks WHERE batch_id = ?",
  ).bind(batchId).all<{ chunk_key: string; received_digest: string; record_count: number }>();
  const receipts = new Map((receiptRows.results ?? []).map((row) => [row.chunk_key, row]));
  const invalid = manifest.chunks.filter((chunk) => {
    const receipt = receipts.get(chunk.chunkKey);
    return !receipt || receipt.received_digest !== chunk.contentDigest ||
      receipt.record_count !== chunk.recordCount;
  }).length + Math.max(0, receipts.size - manifest.chunks.length);
  return { status: "incomplete", missingOrInvalidChunks: invalid || 1 };
}
