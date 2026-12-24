import assert from "node:assert/strict";
import test from "node:test";
import { finalizeMigrationBatch } from "../cloudflare/worker/migration-import-finalize";

const digest = "a".repeat(64);
const manifest = {
  schemaVersion: 1,
  sourceDigest: digest,
  totalRecordCount: 3,
  chunks: [
    { chunkKey: "users:users:0", recordCount: 1, contentDigest: "b".repeat(64) },
    { chunkKey: "app_records:companies:0", recordCount: 2, contentDigest: "c".repeat(64) },
  ],
};

function fakeDb(options: {
  status?: string;
  manifestJson?: string;
  changes?: number;
  receipts?: Array<{ chunk_key: string; received_digest: string; record_count: number }>;
} = {}) {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const state = {
    status: options.status ?? "running",
    manifestJson: options.manifestJson ?? JSON.stringify(manifest),
    changes: options.changes ?? 1,
    receipts: options.receipts ?? [
      { chunk_key: "users:users:0", received_digest: "b".repeat(64), record_count: 1 },
      { chunk_key: "app_records:companies:0", received_digest: "c".repeat(64), record_count: 2 },
    ],
  };
  const db = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement = {
        bind(...args: unknown[]) { values = args; statements.push({ sql, values }); return statement; },
        async first<T>() {
          if (sql.includes("LEFT JOIN migration_import_state")) {
            return { status: state.status, source_digest: digest, manifest_json: state.manifestJson } as T;
          }
          if (sql.includes("SELECT status FROM migration_batches")) return { status: state.status } as T;
          return null;
        },
        async all<T>() { return { results: state.receipts as T[] }; },
        async run() {
          if (sql.includes("UPDATE migration_batches")) {
            if ((state.status === "running" || state.status === "failed") && state.changes > 0) {
              state.status = "completed";
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
      return statement;
    },
  };
  return { db, statements, state };
}

test("completes only after matching all manifest chunk receipts", async () => {
  const fake = fakeDb();
  const result = await finalizeMigrationBatch(fake.db, "batch-1", "2026-12-24T10:00:00.000Z");
  assert.deepEqual(result, { status: "completed", alreadyCompleted: false });
  assert.equal(fake.state.status, "completed");
  const update = fake.statements.find((item) => item.sql.includes("UPDATE migration_batches"));
  assert.ok(update);
  assert.match(update!.sql, /json_each/);
  assert.match(update!.sql, /received_digest/);
  assert.match(update!.sql, /record_count/);
});

test("does not finalize if a chunk receipt is missing", async () => {
  const fake = fakeDb({ changes: 0, receipts: [
    { chunk_key: "users:users:0", received_digest: "b".repeat(64), record_count: 1 },
  ] });
  const result = await finalizeMigrationBatch(fake.db, "batch-1", "2026-12-24T10:00:00.000Z");
  assert.deepEqual(result, { status: "incomplete", missingOrInvalidChunks: 1 });
  assert.equal(fake.state.status, "running");
});

test("does not finalize when a receipt digest or count differs", async () => {
  const fake = fakeDb({ changes: 0, receipts: [
    { chunk_key: "users:users:0", received_digest: "f".repeat(64), record_count: 1 },
    { chunk_key: "app_records:companies:0", received_digest: "c".repeat(64), record_count: 2 },
  ] });
  const result = await finalizeMigrationBatch(fake.db, "batch-1", "2026-12-24T10:00:00.000Z");
  assert.deepEqual(result, { status: "incomplete", missingOrInvalidChunks: 1 });
});

test("is idempotent for an already completed migration", async () => {
  const fake = fakeDb({ status: "completed" });
  const result = await finalizeMigrationBatch(fake.db, "batch-1", "2026-12-24T10:00:00.000Z");
  assert.deepEqual(result, { status: "completed", alreadyCompleted: true });
  assert.equal(fake.statements.some((item) => item.sql.includes("UPDATE migration_batches")), false);
});

test("does not finalize a rolled-back batch", async () => {
  const fake = fakeDb({ status: "rolled_back" });
  const result = await finalizeMigrationBatch(fake.db, "batch-1", "2026-12-24T10:00:00.000Z");
  assert.deepEqual(result, { status: "not_resumable", batchStatus: "rolled_back" });
});

test("rejects malformed stored manifest and timestamps", async () => {
  const malformed = fakeDb({ manifestJson: "{broken" });
  await assert.rejects(
    finalizeMigrationBatch(malformed.db, "batch-1", "2026-12-24T10:00:00.000Z"),
    /INVALID_STORED_MIGRATION_MANIFEST/,
  );
  const valid = fakeDb();
  await assert.rejects(
    finalizeMigrationBatch(valid.db, "batch-1", "tomorrow"),
    /INVALID_MIGRATION_FINALIZE_REQUEST/,
  );
});

test("does not finalize when an unexpected extra chunk receipt exists", async () => {
  const fake = fakeDb({ changes: 0, receipts: [
    { chunk_key: "users:users:0", received_digest: "b".repeat(64), record_count: 1 },
    { chunk_key: "app_records:companies:0", received_digest: "c".repeat(64), record_count: 2 },
    { chunk_key: "app_records:unexpected:0", received_digest: "d".repeat(64), record_count: 1 },
  ] });
  const result = await finalizeMigrationBatch(fake.db, "batch-1", "2026-12-24T10:00:00.000Z");
  assert.deepEqual(result, { status: "incomplete", missingOrInvalidChunks: 1 });
  assert.equal(fake.state.status, "running");
});

test("rejects stored manifests whose declared total differs from chunk totals", async () => {
  const invalid = { ...manifest, totalRecordCount: 4 };
  const fake = fakeDb({ manifestJson: JSON.stringify(invalid) });
  await assert.rejects(
    finalizeMigrationBatch(fake.db, "batch-1", "2026-12-24T10:00:00.000Z"),
    /INVALID_STORED_MIGRATION_MANIFEST/,
  );
  assert.equal(fake.statements.some((item) => item.sql.includes("UPDATE migration_batches")), false);
});
