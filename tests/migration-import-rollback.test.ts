import assert from "node:assert/strict";
import test from "node:test";
import { rollbackMigrationBatch, type RollbackDatabase, type RollbackStatement } from "../cloudflare/worker/migration-import-rollback";

const receipts = [{
  chunk_key: "app_records:companies:0",
  received_digest: "a".repeat(64),
  record_count: 1,
  imported_at: "2026-12-24T10:00:00.000Z",
}];
const records = [{
  chunkKey: "app_records:companies:0",
  target: "app_records" as const,
  collection: "companies",
  recordId: "company-1",
  ownerUserId: null,
  payload: { id: "company-1", name: "Company" },
  importedAt: "2026-12-24T10:00:00.000Z",
}];

function fakeDb(status = "running") {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  let currentStatus = status;
  let batchCalls = 0;
  const db: RollbackDatabase = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement: RollbackStatement = {
        bind(...args: unknown[]) { values = args; statements.push({ sql, values }); return statement; },
        async first<T>() {
          return { status: currentStatus } as T;
        },
      };
      return statement;
    },
    async batch(items) {
      batchCalls += 1;
      assert.equal(items.length, 7);
      currentStatus = "rolled_back";
      return items.map(() => ({ success: true }));
    },
  };
  return { db, statements, get currentStatus() { return currentStatus; }, get batchCalls() { return batchCalls; } };
}

test("rollback uses one atomic batch, exact row predicates and a duplicate-key assertion", async () => {
  const fake = fakeDb();
  const result = await rollbackMigrationBatch(fake.db, "batch-1", "importer-1", "rollback-admin", receipts, records, "2026-12-24T11:00:00.000Z");
  assert.deepEqual(result, { status: "rolled_back", alreadyRolledBack: false });
  assert.equal(fake.batchCalls, 1);
  assert.match(fake.statements.find((item) => item.sql.startsWith("INSERT INTO migration_batches"))?.sql ?? "", /^INSERT INTO migration_batches/);
  assert.match(fake.statements.find((item) => item.sql.startsWith("INSERT INTO migration_batches"))?.sql ?? "", /received_digest/);
  assert.match(fake.statements.find((item) => item.sql.startsWith("INSERT INTO migration_batches"))?.sql ?? "", /payload_json/);
  assert.match(fake.statements.find((item) => item.sql.startsWith("INSERT INTO migration_batches"))?.sql ?? "", /json_tree/);
  assert.match(fake.statements.find((item) => item.sql.startsWith("INSERT INTO migration_batches"))?.sql ?? "", /audit_logs/);
  assert.ok(fake.statements.some((item) => item.sql.startsWith("DELETE FROM app_records")));
  assert.ok(fake.statements.some((item) => item.sql.startsWith("UPDATE migration_batches")));
  const precondition = fake.statements.find((item) => item.sql.startsWith("INSERT INTO migration_batches"));
  const rollbackAudit = fake.statements.find((item) => item.sql.startsWith("INSERT INTO audit_logs"));
  assert.equal(precondition?.values[4], "importer-1");
  assert.equal(rollbackAudit?.values[1], "rollback-admin");
});

test("rollback refuses invalid timestamps, receipt digests and mismatched record counts", async () => {
  const fake = fakeDb();
  await assert.rejects(
    rollbackMigrationBatch(fake.db, "batch-1", "importer-1", "rollback-admin", receipts, records, "later"),
    /INVALID_MIGRATION_ROLLBACK_REQUEST/,
  );
  await assert.rejects(
    rollbackMigrationBatch(fake.db, "batch-1", "importer-1", "rollback-admin", [{ ...receipts[0], received_digest: "bad" }], records, "2026-12-24T11:00:00.000Z"),
    /INVALID_MIGRATION_ROLLBACK_RECEIPTS/,
  );
  await assert.rejects(
    rollbackMigrationBatch(fake.db, "batch-1", "importer-1", "rollback-admin", [{ ...receipts[0], record_count: 2 }], records, "2026-12-24T11:00:00.000Z"),
    /MIGRATION_ROLLBACK_RECORD_COUNT_MISMATCH/,
  );
  assert.equal(fake.batchCalls, 0);
});

test("rollback does not mutate a missing or already rolled-back batch", async () => {
  const missing = fakeDb("rolled_back");
  const result = await rollbackMigrationBatch(missing.db, "batch-1", "importer-1", "rollback-admin", receipts, records, "2026-12-24T11:00:00.000Z");
  assert.deepEqual(result, { status: "rolled_back", alreadyRolledBack: true });
  assert.equal(missing.batchCalls, 0);
  const preview = fakeDb("preview");
  const blocked = await rollbackMigrationBatch(preview.db, "batch-1", "importer-1", "rollback-admin", [], [], "2026-12-24T11:00:00.000Z");
  assert.deepEqual(blocked, { status: "not_rollbackable", batchStatus: "preview" });
  assert.equal(preview.batchCalls, 0);
});
