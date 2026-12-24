export interface FinalizeStatement {
  bind(...values: unknown[]): FinalizeStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}
export interface FinalizeBatchResult { success?: boolean; meta?: { changes?: number } }
export interface FinalizeDatabase {
  prepare(query: string): FinalizeStatement;
  batch(statements: FinalizeStatement[]): Promise<FinalizeBatchResult[]>;
}
interface StoredManifest {
  schemaVersion: 1; sourceDigest: string; totalRecordCount: number;
  chunks: Array<{ chunkKey: string; contentDigest: string; recordCount: number }>;
}
function parseFinalizeManifest(value: unknown): StoredManifest {
  if (typeof value !== "string") throw new Error("MIGRATION_MANIFEST_MISSING");
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error("MIGRATION_MANIFEST_INVALID"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("MIGRATION_MANIFEST_INVALID");
  const manifest = parsed as Record<string, unknown>;
  if (manifest.schemaVersion !== 1 || typeof manifest.sourceDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(manifest.sourceDigest) ||
      !Number.isSafeInteger(manifest.totalRecordCount) || (manifest.totalRecordCount as number) < 0 ||
      !Array.isArray(manifest.chunks)) throw new Error("MIGRATION_MANIFEST_INVALID");
  const keys = new Set<string>();
  let total = 0;
  for (const raw of manifest.chunks) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("MIGRATION_MANIFEST_INVALID");
    const chunk = raw as Record<string, unknown>;
    if (typeof chunk.chunkKey !== "string" || !chunk.chunkKey.trim() || keys.has(chunk.chunkKey) ||
        typeof chunk.contentDigest !== "string" || !/^[a-f0-9]{64}$/.test(chunk.contentDigest) ||
        !Number.isSafeInteger(chunk.recordCount) || (chunk.recordCount as number) < 1 ||
        (chunk.recordCount as number) > 100) throw new Error("MIGRATION_MANIFEST_INVALID");
    keys.add(chunk.chunkKey); total += chunk.recordCount as number;
  }
  if (total !== manifest.totalRecordCount) throw new Error("MIGRATION_MANIFEST_COUNT_MISMATCH");
  return manifest as unknown as StoredManifest;
}
export type MigrationFinalizeResult = "completed" | "already_completed";
/**
 * Finalizes only when every manifest chunk has one matching durable receipt.
 * The conditional UPDATE repeats all checks inside the D1 transaction.
 */
export async function finalizeMigrationImport(
  db: FinalizeDatabase, batchId: string, completedAt: string,
): Promise<MigrationFinalizeResult> {
  if (typeof batchId !== "string" || !batchId.trim() || typeof completedAt !== "string" ||
      !/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/.test(completedAt) ||
      !Number.isFinite(Date.parse(completedAt)) || new Date(completedAt).toISOString() !== completedAt) {
    throw new Error("INVALID_MIGRATION_FINALIZE_REQUEST");
  }
  const stored = await db.prepare(
    "SELECT b.status, s.manifest_json FROM migration_batches b JOIN migration_import_state s ON s.batch_id = b.id WHERE b.id = ?",
  ).bind(batchId).first<{ status: string; manifest_json: string }>();
  if (!stored) throw new Error("MIGRATION_BATCH_NOT_FOUND");
  if (stored.status === "completed") return "already_completed";
  if (stored.status !== "running" && stored.status !== "failed") throw new Error("MIGRATION_BATCH_NOT_RESUMABLE");
  const manifest = parseFinalizeManifest(stored.manifest_json);
  const statement = db.prepare(`UPDATE migration_batches
    SET status = 'completed', completed_at = ?
    WHERE id = ? AND status IN ('running', 'failed')
      AND EXISTS (
        SELECT 1 FROM migration_import_state s
        WHERE s.batch_id = migration_batches.id AND s.source_digest = ?
          AND json_valid(s.manifest_json)
          AND CAST(json_extract(s.manifest_json, '$.totalRecordCount') AS INTEGER) =
            (SELECT COALESCE(SUM(record_count), 0) FROM migration_import_chunks WHERE batch_id = migration_batches.id)
          AND (SELECT COUNT(*) FROM migration_import_chunks WHERE batch_id = migration_batches.id) =
            json_array_length(json_extract(s.manifest_json, '$.chunks'))
          AND NOT EXISTS (
            SELECT 1 FROM json_each(s.manifest_json, '$.chunks') c
            LEFT JOIN migration_import_chunks r
              ON r.batch_id = s.batch_id AND r.chunk_key = json_extract(c.value, '$.chunkKey')
            WHERE r.batch_id IS NULL OR r.received_digest <> json_extract(c.value, '$.contentDigest')
              OR r.record_count <> json_extract(c.value, '$.recordCount')
          )
          AND NOT EXISTS (
            SELECT 1 FROM migration_import_chunks r WHERE r.batch_id = s.batch_id
              AND NOT EXISTS (SELECT 1 FROM json_each(s.manifest_json, '$.chunks') c
                WHERE json_extract(c.value, '$.chunkKey') = r.chunk_key)
          )
      )`).bind(completedAt, batchId, manifest.sourceDigest);
  const results = await db.batch([statement]);
  if (results.some((result) => result.success === false)) throw new Error("MIGRATION_FINALIZE_FAILED");
  if (results[0]?.meta?.changes === 0) {
    const latest = await db.prepare("SELECT status FROM migration_batches WHERE id = ?")
      .bind(batchId).first<{ status: string }>();
    if (latest?.status === "completed") return "already_completed";
    throw new Error("MIGRATION_IMPORT_INCOMPLETE");
  }
  const latest = await db.prepare("SELECT status FROM migration_batches WHERE id = ?")
    .bind(batchId).first<{ status: string }>();
  if (latest?.status !== "completed") throw new Error("MIGRATION_FINALIZE_NOT_COMMITTED");
  return "completed";
}
