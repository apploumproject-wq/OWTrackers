import assert from "node:assert/strict";
import test from "node:test";
import { buildMigrationImportManifest, stableJson, verifyMigrationChunk } from "../cloudflare/worker/migration-import-manifest";
import type { MigrationImportChunk, MigrationImportPlan } from "../cloudflare/worker/migration-import-plan";

function plan(): MigrationImportPlan {
  const chunk: MigrationImportChunk = {
    chunkKey: "app_records:companies:0",
    target: "app_records",
    collection: "companies",
    chunkIndex: 0,
    records: [{
      recordId: "company-1",
      ownerUserId: null,
      payload: { id: "company-1", name: "Company", settings: { b: 2, a: 1 } },
    }],
  };
  return { valid: true, totalRecordCount: 1, chunks: [chunk], countsByCollection: { "app_records:companies": 1 }, issues: [] };
}

test("manifest is deterministic and contains descriptors, not business payloads", async () => {
  const first = await buildMigrationImportManifest(plan(), "a".repeat(64));
  const second = await buildMigrationImportManifest(plan(), "a".repeat(64));
  assert.deepEqual(first, second);
  assert.equal(first.totalRecordCount, 1);
  assert.deepEqual(first.chunks[0].recordIds, ["company-1"]);
  assert.equal(JSON.stringify(first).includes("Company"), false);
  assert.equal(first.chunks[0].contentDigest.length, 64);
});

test("canonical JSON ignores object key order but preserves array order", () => {
  assert.equal(stableJson({ a: 1, b: { x: 2, y: 3 } }), stableJson({ b: { y: 3, x: 2 }, a: 1 }));
  assert.notEqual(stableJson(["a", "b"]), stableJson(["b", "a"]));
});

test("chunk verification detects changed payloads and record identity", async () => {
  const source = plan();
  const manifest = await buildMigrationImportManifest(source, "b".repeat(64));
  assert.equal(await verifyMigrationChunk(source.chunks[0], manifest.chunks[0]), true);

  const changedPayload = structuredClone(source.chunks[0]);
  changedPayload.records[0].payload.name = "Tampered";
  assert.equal(await verifyMigrationChunk(changedPayload, manifest.chunks[0]), false);

  const changedId = structuredClone(source.chunks[0]);
  changedId.records[0].recordId = "company-2";
  assert.equal(await verifyMigrationChunk(changedId, manifest.chunks[0]), false);
});

test("manifest rejects invalid source digests and inconsistent plans", async () => {
  await assert.rejects(() => buildMigrationImportManifest(plan(), "not-a-digest"), /INVALID_SOURCE_DIGEST/);
  const invalid = plan();
  invalid.totalRecordCount = 2;
  await assert.rejects(() => buildMigrationImportManifest(invalid, "c".repeat(64)), /IMPORT_PLAN_COUNT_MISMATCH/);
});

test("manifest rejects duplicate record IDs across chunks and inconsistent chunk keys", async () => {
  const duplicate = plan();
  const second = structuredClone(duplicate.chunks[0]);
  second.chunkIndex = 1;
  second.chunkKey = "app_records:companies:1";
  duplicate.chunks.push(second);
  duplicate.totalRecordCount = 2;
  await assert.rejects(
    () => buildMigrationImportManifest(duplicate, "d".repeat(64)),
    /DUPLICATE_IMPORT_RECORD_ACROSS_CHUNKS/,
  );

  const malformed = plan();
  malformed.chunks[0].chunkKey = "app_records:companies:9";
  await assert.rejects(
    () => buildMigrationImportManifest(malformed, "e".repeat(64)),
    /INVALID_IMPORT_CHUNK/,
  );
});
