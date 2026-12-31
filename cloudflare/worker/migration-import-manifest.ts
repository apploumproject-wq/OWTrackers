import type { MigrationImportChunk, MigrationImportPlan, MigrationImportTarget } from "./migration-import-plan";

export interface MigrationManifestChunk {
  chunkKey: string;
  target: MigrationImportTarget;
  collection: string;
  chunkIndex: number;
  recordIds: string[];
  recordCount: number;
  contentDigest: string;
}

export interface MigrationImportManifest {
  schemaVersion: 1;
  sourceDigest: string;
  totalRecordCount: number;
  chunks: MigrationManifestChunk[];
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(source).sort().map((key) => [key, stableValue(source[key])]));
  }
  return value;
}

export function stableJson(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function validDigest(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

function chunkContent(chunk: MigrationImportChunk): unknown {
  return {
    chunkKey: chunk.chunkKey,
    target: chunk.target,
    collection: chunk.collection,
    chunkIndex: chunk.chunkIndex,
    records: chunk.records.map((record) => ({
      recordId: record.recordId,
      ownerUserId: record.ownerUserId,
      payload: record.payload,
    })),
  };
}

/**
 * Stores only chunk descriptors and record IDs in D1 metadata. The backup and
 * imported payloads stay on the administrator's device and are resent when
 * a missing chunk must be resumed.
 */
export async function buildMigrationImportManifest(
  plan: MigrationImportPlan,
  sourceDigest: string,
): Promise<MigrationImportManifest> {
  if (!validDigest(sourceDigest)) throw new Error("INVALID_SOURCE_DIGEST");
  if (!plan.valid) throw new Error("INVALID_IMPORT_PLAN");

  const seenChunkKeys = new Set<string>();
  const seenRecordIds = new Map<string, Set<string>>();
  const chunks: MigrationManifestChunk[] = [];
  for (const chunk of plan.chunks) {
    if (!chunk.chunkKey || seenChunkKeys.has(chunk.chunkKey) ||
        !Number.isInteger(chunk.chunkIndex) || chunk.chunkIndex < 0 ||
        !["users", "app_records", "supervisor_permissions", "planning_access"].includes(chunk.target) ||
        !chunk.collection || chunk.records.length === 0 || chunk.records.length > 100 ||
        chunk.chunkKey !== `${chunk.target}:${chunk.collection}:${chunk.chunkIndex}`) {
      throw new Error("INVALID_IMPORT_CHUNK");
    }
    seenChunkKeys.add(chunk.chunkKey);
    const recordIds = chunk.records.map((record) => record.recordId);
    if (recordIds.some((id) => typeof id !== "string" || !id.trim()) ||
        new Set(recordIds).size !== recordIds.length) {
      throw new Error("INVALID_IMPORT_RECORD_IDS");
    }
    const groupKey = `${chunk.target}:${chunk.collection}`;
    const groupIds = seenRecordIds.get(groupKey) ?? new Set<string>();
    if (recordIds.some((id) => groupIds.has(id))) throw new Error("DUPLICATE_IMPORT_RECORD_ACROSS_CHUNKS");
    recordIds.forEach((id) => groupIds.add(id));
    seenRecordIds.set(groupKey, groupIds);
    chunks.push({
      chunkKey: chunk.chunkKey,
      target: chunk.target,
      collection: chunk.collection,
      chunkIndex: chunk.chunkIndex,
      recordIds,
      recordCount: chunk.records.length,
      contentDigest: await sha256(stableJson(chunkContent(chunk))),
    });
  }

  const totalRecordCount = chunks.reduce((sum, chunk) => sum + chunk.recordCount, 0);
  if (totalRecordCount !== plan.totalRecordCount) throw new Error("IMPORT_PLAN_COUNT_MISMATCH");
  return { schemaVersion: 1, sourceDigest, totalRecordCount, chunks };
}

export async function verifyMigrationChunk(
  chunk: MigrationImportChunk,
  expected: MigrationManifestChunk,
): Promise<boolean> {
  if (chunk.chunkKey !== expected.chunkKey || chunk.target !== expected.target ||
      chunk.collection !== expected.collection || chunk.chunkIndex !== expected.chunkIndex ||
      chunk.records.length !== expected.recordCount ||
      stableJson(chunk.records.map((record) => record.recordId)) !== stableJson(expected.recordIds)) {
    return false;
  }
  return await sha256(stableJson(chunkContent(chunk))) === expected.contentDigest;
}
