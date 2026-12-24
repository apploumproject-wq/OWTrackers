import { test } from "node:test";
import assert from "node:assert/strict";
import { hasBlockingMigration } from "../cloudflare/worker/migration-write-guard";

function fakeDb(row: { id: string } | null) {
  let query = "";
  return {
    get query() { return query; },
    prepare(sql: string) {
      query = sql;
      return {
        bind(..._values: unknown[]) { return this; },
        async first<T>() { return row as T | null; },
      };
    },
  };
}

test("migration guard allows writes when no incomplete batch exists", async () => {
  const db = fakeDb(null);
  assert.equal(await hasBlockingMigration(db), false);
  assert.match(db.query, /status IN \('running', 'failed'\)/);
});

test("migration guard blocks writes when an incomplete batch exists", async () => {
  assert.equal(await hasBlockingMigration(fakeDb({ id: "batch_1" })), true);
});
