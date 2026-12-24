import assert from "node:assert/strict";
import test from "node:test";
import worker, { type Env } from "../cloudflare/worker/index";

const token = "B".repeat(43);
const actor = {
  id: "cloud-admin", username: "cloudadmin", username_normalized: "cloudadmin",
  matricule: null, matricule_normalized: null, email: "admin@example.test",
  email_normalized: "admin@example.test", full_name: "Cloud Admin", role: "admin",
  account_status: "actif", is_primary_admin: 1, password_hash: "private", profile_json: "{}",
};
const backup = {
  format: "owtrackers-local-backup",
  version: 1,
  app: "OWTrackers",
  createdAt: "2026-12-24T10:00:00.000Z",
  sourceOrigin: "https://old-owtrackers.example",
  entries: {
    owtrackers_accounts_v2: [
      { id: "local-admin", username: "oldadmin", email: "oldadmin@example.test", fullName: "Old Admin", role: "admin", isPrimaryAdmin: true, passwordHash: "a".repeat(32) + "$" + "b".repeat(64) },
    ],
  },
  summary: { keyCount: 1, recordCount: 1, jsonBytes: 1000 },
};

test("rollback rejects a backup whose digest differs from the stored migration before any deletion", async () => {
  let batchCalls = 0;
  const env = {
    APP_ORIGIN: "https://owtrackers.example",
    DB: {
      prepare(query: string) {
        return {
          bind() { return this; },
          async first<T>() {
            if (query.includes("FROM sessions s JOIN users u")) return actor as T;
            if (query.includes("SELECT b.status, b.started_by, b.source_digest")) {
              return {
                status: "failed",
                started_by: "cloud-admin",
                source_digest: "a".repeat(64),
                manifest_json: JSON.stringify({ schemaVersion: 1, sourceDigest: "a".repeat(64), totalRecordCount: 0, chunks: [] }),
                user_mapping_json: JSON.stringify({ "local-admin": "cloud-admin" }),
                primary_admin_source_id: "local-admin",
                primary_admin_target_id: "cloud-admin",
              } as T;
            }
            return null;
          },
          async all<T>() { return { results: [] as T[] }; },
          async run() { return { success: true, meta: { changes: 0 } }; },
        };
      },
      async batch() { batchCalls += 1; return []; },
    },
  } as unknown as Env;
  const request = new Request("https://owtrackers.example/api/migration/rollback", {
    method: "POST",
    headers: {
      origin: "https://owtrackers.example",
      cookie: `__Host-owtrackers_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ batchId: "batch-1", backup, sourceDigest: "f".repeat(64) }),
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 409);
  const body = await response.json() as { error: string };
  assert.equal(body.error, "source_digest_mismatch");
  assert.equal(batchCalls, 0);
});
