import assert from "node:assert/strict";
import test from "node:test";
import { acquireMigrationBatch, type AcquireDatabase, type AcquireStatement } from "../cloudflare/worker/migration-import-acquire";

const digest = "a".repeat(64);
const request = {
  batchId: "batch-new",
  sourceLabel: "local-backup",
  sourceDigest: digest,
  startedBy: "admin-1",
  summary: { recordCount: 3 },
  manifest: { schemaVersion: 1 as const, sourceDigest: digest, totalRecordCount: 3, chunks: [] },
  userMapping: { "source-admin": "admin-1" },
  primaryAdminSourceId: "source-admin",
  primaryAdminTargetId: "admin-1",
  createdAt: "2026-12-24T10:00:00.000Z",
};

function fakeDb(existing: { id: string; status: string } | null = null) {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  let batchCalls = 0;
  let created = false;
  const db: AcquireDatabase = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement: AcquireStatement = {
        bind(...args: unknown[]) { values = args; statements.push({ sql, values }); return statement; },
        async first<T>() {
          if (sql.includes("SELECT id, status FROM migration_batches WHERE source_digest")) {
            const reusable = existing?.status === "rolled_back" ? null : existing;
            return (reusable ?? (created ? { id: request.batchId, status: "running" } : null)) as T | null;
          }
          if (sql.includes("LEFT JOIN migration_import_state")) {
            return (created ? { id: request.batchId, status: "running", batch_id: request.batchId } : null) as T | null;
          }
          return null;
        },
      };
      return statement;
    },
    async batch(items) {
      batchCalls += 1;
      assert.equal(items.length, 2);
      assert.match(statements.at(-2)?.sql ?? "", /INSERT INTO migration_batches/);
      assert.match(statements.at(-2)?.sql ?? "", /NOT EXISTS \(SELECT 1 FROM migration_batches WHERE status IN \('running', 'failed'\)\)/);
      assert.match(statements.at(-1)?.sql ?? "", /INSERT INTO migration_import_state/);
      created = true;
      return [{ success: true, meta: { changes: 1 } }, { success: true, meta: { changes: 1 } }];
    },
  };
  return { db, statements, get batchCalls() { return batchCalls; } };
}

test("acquires the active migration slot and persists state in one D1 batch", async () => {
  const fake = fakeDb();
  const result = await acquireMigrationBatch(fake.db, request);
  assert.deepEqual(result, { status: "created", batchId: "batch-new" });
  assert.equal(fake.batchCalls, 1);
  const batchInsert = fake.statements.find((item) => item.sql.includes("INSERT INTO migration_batches"));
  const stateInsert = fake.statements.find((item) => item.sql.includes("INSERT INTO migration_import_state"));
  assert.ok(batchInsert);
  assert.ok(stateInsert);
  assert.equal(batchInsert.values[3], JSON.stringify(request.summary));
  assert.equal(stateInsert.values[2], JSON.stringify(request.manifest));
  assert.equal(stateInsert.values[3], JSON.stringify(request.userMapping));
});

test("returns the existing batch for an identical source digest without writing", async () => {
  const fake = fakeDb({ id: "batch-existing", status: "failed" });
  const result = await acquireMigrationBatch(fake.db, request);
  assert.deepEqual(result, { status: "existing", batchId: "batch-existing", batchStatus: "failed" });
  assert.equal(fake.batchCalls, 0);
});

test("rejects a manifest whose source digest differs from the request", async () => {
  const fake = fakeDb();
  await assert.rejects(
    acquireMigrationBatch(fake.db, { ...request, manifest: { ...request.manifest, sourceDigest: "b".repeat(64) } }),
    /INVALID_MIGRATION_BATCH_REQUEST/,
  );
  assert.equal(fake.batchCalls, 0);
});

test("allows the same source digest after a verified rollback", async () => {
  const fake = fakeDb({ id: "batch-rolled-back", status: "rolled_back" });
  const result = await acquireMigrationBatch(fake.db, request);
  assert.deepEqual(result, { status: "created", batchId: "batch-new" });
  assert.equal(fake.batchCalls, 1);
  assert.match(fake.statements[0].sql, /status <> 'rolled_back'/);
});
