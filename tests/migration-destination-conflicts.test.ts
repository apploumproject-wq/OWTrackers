import assert from "node:assert/strict";
import test from "node:test";
import { findMigrationDestinationConflicts } from "../cloudflare/worker/migration-destination-conflicts";
import type { MigrationImportPlan } from "../cloudflare/worker/migration-import-plan";

function fakeDb(existing: Record<string, string[]>) {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  return {
    queries,
    db: {
      prepare(sql: string) {
        return {
          bind(...values: unknown[]) {
            queries.push({ sql, values });
            return {
              async all<T>() {
                let key = "";
                let ids: string[] = [];
                if (sql.includes("FROM app_records")) {
                  key = "app_records:" + String(values[0]);
                  ids = values.slice(1) as string[];
                } else if (sql.includes("FROM users")) {
                  key = "users:users";
                  ids = values as string[];
                } else if (sql.includes("FROM supervisor_permissions")) {
                  key = "supervisor_permissions:supervisor_permissions";
                  ids = values as string[];
                } else if (sql.includes("FROM planning_access")) {
                  key = "planning_access:planning_access";
                  ids = values as string[];
                }
                return { results: (existing[key] ?? []).filter((id) => ids.includes(id)).map((recordId) => ({ recordId })) as T[] };
              },
            };
          },
        };
      },
    },
  };
}

const plan: MigrationImportPlan = {
  valid: true,
  totalRecordCount: 4,
  countsByCollection: {},
  issues: [],
  chunks: [
    { chunkKey: "app_records:companies:0", target: "app_records", collection: "companies", chunkIndex: 0, records: [{ recordId: "company-1", ownerUserId: null, payload: { id: "company-1" } }] },
    { chunkKey: "users:users:0", target: "users", collection: "users", chunkIndex: 0, records: [{ recordId: "user-1", ownerUserId: null, payload: { id: "user-1" } }] },
    { chunkKey: "supervisor_permissions:supervisor_permissions:0", target: "supervisor_permissions", collection: "supervisor_permissions", chunkIndex: 0, records: [{ recordId: "manage:quality", ownerUserId: null, payload: { permission: "manage:quality" } }] },
    { chunkKey: "planning_access:planning_access:0", target: "planning_access", collection: "planning_access", chunkIndex: 0, records: [{ recordId: "user-1", ownerUserId: "user-1", payload: { userId: "user-1" } }] },
  ],
};

test("finds insert-only collisions across all migration targets", async () => {
  const fake = fakeDb({
    "app_records:companies": ["company-1"],
    "users:users": ["user-1"],
    "supervisor_permissions:supervisor_permissions": ["manage:quality"],
    "planning_access:planning_access": ["user-1"],
  });
  const conflicts = await findMigrationDestinationConflicts(fake.db, plan);
  assert.deepEqual(conflicts.map((item) => item.target), [
    "app_records", "users", "supervisor_permissions", "planning_access",
  ]);
  assert.equal(fake.queries.length, 4);
});

test("returns no conflicts for an empty destination", async () => {
  const fake = fakeDb({});
  assert.deepEqual(await findMigrationDestinationConflicts(fake.db, plan), []);
});

test("rejects an unsupported import target instead of skipping its collision check", async () => {
  const fake = fakeDb({});
  const invalid = { ...plan, chunks: [{ ...plan.chunks[0], target: "unsupported" }] } as unknown as MigrationImportPlan;
  await assert.rejects(() => findMigrationDestinationConflicts(fake.db, invalid), /UNSUPPORTED_MIGRATION_CONFLICT_TARGET/);
});
