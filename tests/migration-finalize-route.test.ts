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
const manifest = {
  schemaVersion: 1,
  sourceDigest: "a".repeat(64),
  totalRecordCount: 1,
  chunks: [{
    chunkKey: "app_records:companies:0",
    target: "app_records",
    collection: "companies",
    chunkIndex: 0,
    recordIds: ["company-1"],
    recordCount: 1,
    contentDigest: "b".repeat(64),
  }],
};

function makeEnv(changes: number): Env {
  const state = { status: "running" };
  return {
    APP_ORIGIN: "https://owtrackers.example",
    DB: {
      prepare(query: string) {
        return {
          bind() { return this; },
          async first<T>() {
            if (query.includes("FROM sessions s JOIN users u")) return actor as T;
            if (query.includes("LEFT JOIN migration_import_state")) {
              return { status: state.status, source_digest: "a".repeat(64), manifest_json: JSON.stringify(manifest) } as T;
            }
            if (query.includes("SELECT status FROM migration_batches WHERE id = ?")) {
              return { status: state.status } as T;
            }
            return null;
          },
          async all<T>() { return { results: [] as T[] }; },
          async run() {
            if (query.includes("UPDATE migration_batches") && changes > 0) state.status = "completed";
            return { success: true, meta: { changes } };
          },
        };
      },
    },
  } as unknown as Env;
}

function makeRequest() {
  return new Request("https://owtrackers.example/api/migration/finalize", {
    method: "POST",
    headers: {
      origin: "https://owtrackers.example",
      cookie: `__Host-owtrackers_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ batchId: "batch-1" }),
  });
}

test("finalize route returns success only after the atomic manifest check commits", async () => {
  const response = await worker.fetch(makeRequest(), makeEnv(1));
  assert.equal(response.status, 200);
  const body = await response.json() as { batchId: string; status: string; alreadyCompleted: boolean };
  assert.deepEqual(body, { batchId: "batch-1", status: "completed", alreadyCompleted: false });
});

test("finalize route returns conflict when the manifest still has missing receipts", async () => {
  const response = await worker.fetch(makeRequest(), makeEnv(0));
  assert.equal(response.status, 409);
  const body = await response.json() as { error: string; missingOrInvalidChunks: number };
  assert.equal(body.error, "migration_chunks_incomplete");
  assert.equal(body.missingOrInvalidChunks, 1);
});
