import assert from "node:assert/strict";
import test from "node:test";
import { applyImportChunkIdempotently, buildImportChunkStatements } from "../cloudflare/worker/migration-import-write";
import type { MigrationImportChunk } from "../cloudflare/worker/migration-import-plan";

function fakeDb(
  receipt: { received_digest: string; record_count: number } | null = null,
  batchCreatesReceipt = true,
) {
  const captured: Array<{ sql: string; values: unknown[] }> = [];
  let storedReceipt = receipt;
  let batchCalls = 0;
  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          captured.push({ sql, values });
          return {
            bind() { throw new Error("unexpected rebind"); },
            async first<T>() {
              if (sql.includes("SELECT received_digest")) return storedReceipt as T | null;
              return null;
            },
          };
        },
      };
    },
    async batch() {
      batchCalls += 1;
      const receiptStatement = [...captured].reverse().find(({ sql }) => sql.includes("INSERT INTO migration_import_chunks"));
      if (batchCreatesReceipt && receiptStatement) {
        storedReceipt = {
          received_digest: String(receiptStatement.values[2]),
          record_count: Number(receiptStatement.values[3]),
        };
      }
      return [];
    },
  };
  return { captured, db, get batchCalls() { return batchCalls; } };
}

const digest = "a".repeat(64);
const validLegacyHash = "a".repeat(32) + "$" + "b".repeat(64);
const base = {
  chunkKey: "app_records:companies:0",
  target: "app_records" as const,
  collection: "companies",
  chunkIndex: 0,
  records: [{ recordId: "company-1", ownerUserId: null, payload: { id: "company-1", name: "A" } }],
};

test("app record chunk writes use INSERT-only statements and append an idempotency receipt", () => {
  const { db, captured } = fakeDb();
  const statements = buildImportChunkStatements(db, "batch-1", base, digest, "admin-1", "2026-01-01T00:00:00.000Z");
  assert.equal(statements.length, 2);
  assert.match(captured[0].sql, /^INSERT INTO app_records/);
  assert.match(captured[1].sql, /^INSERT INTO migration_import_chunks/);
  assert.equal(captured[0].values[0], "companies");
  assert.equal(captured[0].values[1], "company-1");
  assert.equal(captured[1].values[1], base.chunkKey);
  assert.equal(captured[1].values[2], digest);
  assert.ok(captured.every(({ sql }) => !/\bUPDATE\b|\bREPLACE\b|\bON\s+CONFLICT\b|\bOR\s+IGNORE\b/i.test(sql)));
});

test("new-user writes never import the primary administrator", () => {
  const { db, captured } = fakeDb();
  const chunk: MigrationImportChunk = {
    chunkKey: "users:users:0", target: "users", collection: "users", chunkIndex: 0,
    records: [{
      recordId: "employee-1", ownerUserId: null,
      payload: {
        id: "employee-1", username: "employee", username_normalized: "employee",
        matricule: null, matricule_normalized: null, email: null, email_normalized: null,
        full_name: "Employee", role: "employee", account_status: "actif",
        is_primary_admin: 0, password_hash: validLegacyHash, profile_json: "{}",
      },
    }],
  };
  buildImportChunkStatements(db, "batch-1", chunk, digest, "admin-1", "2026-01-01T00:00:00.000Z");
  assert.match(captured[0].sql, /^INSERT INTO users/);
  assert.match(captured[0].sql, /is_primary_admin, password_hash/);
  assert.equal(captured[0].values[0], "employee-1");
  assert.equal(captured[0].values.includes(validLegacyHash), true);
});

test("permission and planning records are insert-only and strictly validated", () => {
  const permissions = fakeDb();
  buildImportChunkStatements(permissions.db, "batch-1", {
    chunkKey: "supervisor_permissions:supervisor_permissions:0",
    target: "supervisor_permissions", collection: "supervisor_permissions", chunkIndex: 0,
    records: [{ recordId: "manage:quality", ownerUserId: null, payload: { permission: "manage:quality", enabled: 1 } }],
  }, digest, "admin-1", "2026-01-01T00:00:00.000Z");
  assert.match(permissions.captured[0].sql, /^INSERT INTO supervisor_permissions/);

  const malicious = fakeDb();
  assert.throws(() => buildImportChunkStatements(malicious.db, "batch-1", {
    chunkKey: "supervisor_permissions:supervisor_permissions:0",
    target: "supervisor_permissions", collection: "supervisor_permissions", chunkIndex: 0,
    records: [{ recordId: "admin:delete_everything", ownerUserId: null, payload: { permission: "admin:delete_everything", enabled: 1 } }],
  }, digest, "admin-1", "2026-01-01T00:00:00.000Z"), /INVALID_PERMISSION_RECORD/);

  const planning = fakeDb();
  assert.throws(() => buildImportChunkStatements(planning.db, "batch-1", {
    chunkKey: "planning_access:planning_access:0",
    target: "planning_access", collection: "planning_access", chunkIndex: 0,
    records: [{ recordId: "employee-1", ownerUserId: "employee-1", payload: { userId: "employee-1", enabled: 0 } }],
  }, digest, "admin-1", "2026-01-01T00:00:00.000Z"), /INVALID_PLANNING_ACCESS_RECORD/);
});

test("rejects malformed timestamps and inconsistent chunk identities", () => {
  const { db } = fakeDb();
  assert.throws(() => buildImportChunkStatements(db, "batch-1", base, digest, "admin-1", "yesterday"), /INVALID_IMPORT_TIMESTAMP/);
  assert.throws(() => buildImportChunkStatements(db, "batch-1", { ...base, chunkKey: "app_records:companies:9" }, digest, "admin-1", "2026-01-01T00:00:00.000Z"), /INVALID_CHUNK_IDENTITY/);
});

test("rejects unsupported targets, empty chunks and malformed digests", () => {
  const { db } = fakeDb();
  assert.throws(() => buildImportChunkStatements(db, "batch-1", { ...base, records: [] }, digest, "admin-1", "2026-01-01T00:00:00.000Z"), /INVALID_CHUNK_SIZE/);
  assert.throws(() => buildImportChunkStatements(db, "batch-1", base, "bad", "admin-1", "2026-01-01T00:00:00.000Z"), /INVALID_CHUNK_DIGEST/);
  assert.throws(() => buildImportChunkStatements(db, "batch-1", { ...base, target: "unsupported", chunkKey: "unsupported:companies:0" }, digest, "admin-1", "2026-01-01T00:00:00.000Z"), /UNSUPPORTED_IMPORT_TARGET/);
});

test("rejects malformed imported account hashes and inconsistent normalized identifiers", () => {
  const { db } = fakeDb();
  const chunk: MigrationImportChunk = {
    chunkKey: "users:users:0", target: "users", collection: "users", chunkIndex: 0,
    records: [{
      recordId: "employee-1", ownerUserId: null,
      payload: {
        id: "employee-1", username: "employee", username_normalized: "different",
        matricule: null, matricule_normalized: null, email: null, email_normalized: null,
        full_name: "Employee", role: "employee", account_status: "actif",
        is_primary_admin: 0, password_hash: "pbkdf2$310000$bad$salt", profile_json: "{}",
      },
    }],
  };
  assert.throws(
    () => buildImportChunkStatements(db, "batch-1", chunk, digest, "admin-1", "2026-01-01T00:00:00.000Z"),
    /INVALID_USER_IMPORT_RECORD/,
  );
});

test("rejects business rows whose stored owner differs from their payload", () => {
  const { db } = fakeDb();
  const chunk: MigrationImportChunk = {
    chunkKey: "app_records:activities:0", target: "app_records", collection: "activities", chunkIndex: 0,
    records: [{
      recordId: "activity-1", ownerUserId: "employee-1",
      payload: { id: "activity-1", userId: "employee-2", type: "traitement" },
    }],
  };
  assert.throws(
    () => buildImportChunkStatements(db, "batch-1", chunk, digest, "admin-1", "2026-01-01T00:00:00.000Z"),
    /INVALID_APP_RECORD_OWNER/,
  );
});

test("accepts a correctly formatted PBKDF2 account hash", () => {
  const { db, captured } = fakeDb();
  const pbkdf2Hash = "pbkdf2$310000$" + "A".repeat(22) + "==$" + "B".repeat(43) + "=";
  const chunk: MigrationImportChunk = {
    chunkKey: "users:users:0", target: "users", collection: "users", chunkIndex: 0,
    records: [{
      recordId: "employee-2", ownerUserId: null,
      payload: {
        id: "employee-2", username: "employee.two", username_normalized: "employee.two",
        matricule: null, matricule_normalized: null, email: "two@example.test",
        email_normalized: "two@example.test", full_name: "Employee Two",
        role: "employee", account_status: "actif", is_primary_admin: 0,
        password_hash: pbkdf2Hash, profile_json: "{}",
      },
    }],
  };
  buildImportChunkStatements(db, "batch-1", chunk, digest, "admin-1", "2026-01-01T00:00:00.000Z");
  assert.equal(captured[0].values.includes(pbkdf2Hash), true);
});


test("identical chunk retry is acknowledged without writing again", async () => {
  const { db, batchCalls } = fakeDb({ received_digest: digest, record_count: 1 });
  const result = await applyImportChunkIdempotently(
    db, "batch-1", base, digest, "admin-1", "2026-01-01T00:00:00.000Z",
  );
  assert.equal(result, "already_imported");
  assert.equal(batchCalls, 0);
});

test("chunk retry with a different digest is rejected", async () => {
  const { db, batchCalls } = fakeDb({ received_digest: "b".repeat(64), record_count: 1 });
  await assert.rejects(
    () => applyImportChunkIdempotently(db, "batch-1", base, digest, "admin-1", "2026-01-01T00:00:00.000Z"),
    /CHUNK_RECEIPT_CONFLICT/,
  );
  assert.equal(batchCalls, 0);
});

test("new chunk is committed with its receipt in one D1 batch", async () => {
  const fake = fakeDb();
  const result = await applyImportChunkIdempotently(
    fake.db, "batch-1", base, digest, "admin-1", "2026-01-01T00:00:00.000Z",
  );
  assert.equal(result, "imported");
  assert.equal(fake.batchCalls, 1);
});

test("concurrent identical retry recognizes the winner's durable receipt", async () => {
  let receipt: { received_digest: string; record_count: number } | null = null;
  let batchCalls = 0;
  const db = {
    prepare(sql: string) {
      return {
        bind() {
          return {
            async first<T>() {
              return (sql.includes("SELECT received_digest") ? receipt : null) as T | null;
            },
          };
        },
      };
    },
    async batch() {
      batchCalls += 1;
      receipt = { received_digest: digest, record_count: 1 };
      throw new Error("unique receipt already inserted by concurrent request");
    },
  };
  const result = await applyImportChunkIdempotently(
    db, "batch-1", base, digest, "admin-1", "2026-01-01T00:00:00.000Z",
  );
  assert.equal(result, "already_imported");
  assert.equal(batchCalls, 1);
});


test("chunk write is rejected when the batch is no longer active and no receipt is created", async () => {
  const fake = fakeDb(null, false);
  await assert.rejects(
    () => applyImportChunkIdempotently(fake.db, "batch-1", base, digest, "admin-1", "2026-01-01T00:00:00.000Z"),
    /IMPORT_BATCH_NOT_ACTIVE/,
  );
  assert.equal(fake.batchCalls, 1);
});

test("imports schedule records keyed by userId without inventing a payload ID", () => {
  const { db, captured } = fakeDb();
  const chunk: MigrationImportChunk = {
    chunkKey: "app_records:schedules:0", target: "app_records", collection: "schedules", chunkIndex: 0,
    records: [{
      recordId: "employee-1", ownerUserId: "employee-1",
      payload: {
        userId: "employee-1", employeeName: "Employee One", matricule: "EMP-001",
        teamId: "team-1", teamName: "Team 1", plannedStart: "08:30", plannedEnd: "17:30",
        restDays: ["Samedi", "Dimanche"], isCustom: false,
      },
    }],
  };
  const statements = buildImportChunkStatements(db, "batch-1", chunk, digest, "admin-1", "2026-01-01T00:00:00.000Z");
  assert.match(captured[0].sql, /^INSERT INTO app_records/);
  assert.equal(captured[0].values[1], "employee-1");
  assert.equal(JSON.parse(String(captured[0].values[3])).userId, "employee-1");
  assert.equal("id" in JSON.parse(String(captured[0].values[3])), false);
  assert.equal(statements.length, 2);
});

test("rejects schedule rows whose record key and owner do not match userId", () => {
  const { db } = fakeDb();
  const chunk: MigrationImportChunk = {
    chunkKey: "app_records:schedules:0", target: "app_records", collection: "schedules", chunkIndex: 0,
    records: [{
      recordId: "different-user", ownerUserId: "employee-1",
      payload: { userId: "employee-1", employeeName: "Employee One", matricule: "EMP-001" },
    }],
  };
  assert.throws(
    () => buildImportChunkStatements(db, "batch-1", chunk, digest, "admin-1", "2026-01-01T00:00:00.000Z"),
    /INVALID_APP_RECORD_ID/,
  );
});


test("writer preserves disabled and archived statuses instead of activating imported accounts", () => {
  for (const accountStatus of ["desactive", "archive"]) {
    const { db, captured } = fakeDb();
    const chunk: MigrationImportChunk = {
      chunkKey: "users:users:0", target: "users", collection: "users", chunkIndex: 0,
      records: [{
        recordId: "employee-1", ownerUserId: null,
        payload: {
          id: "employee-1", username: "employee", username_normalized: "employee",
          matricule: null, matricule_normalized: null, email: null, email_normalized: null,
          full_name: "Employee", role: "employee", account_status: accountStatus,
          is_primary_admin: 0, password_hash: validLegacyHash, profile_json: "{}",
        },
      }],
    };
    buildImportChunkStatements(db, "batch-1", chunk, digest, "admin-1", "2026-01-01T00:00:00.000Z");
    assert.equal(captured[0].values[9], accountStatus);
  }
});
