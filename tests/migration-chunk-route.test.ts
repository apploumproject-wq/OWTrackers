import assert from "node:assert/strict";
import test from "node:test";
import worker, { type Env } from "../cloudflare/worker/index";
import { buildMigrationImportManifest } from "../cloudflare/worker/migration-import-manifest";
import type { MigrationImportChunk, MigrationImportPlan } from "../cloudflare/worker/migration-import-plan";

const token = "B".repeat(43);
const actor = {
  id: "cloud-admin", username: "cloudadmin", username_normalized: "cloudadmin",
  matricule: null, matricule_normalized: null, email: "admin@example.test",
  email_normalized: "admin@example.test", full_name: "Cloud Admin", role: "admin",
  account_status: "actif", is_primary_admin: 1, password_hash: "private", profile_json: "{}",
};
const sourceDigest = "a".repeat(64);
const appChunk: MigrationImportChunk = {
  chunkKey: "app_records:companies:0",
  target: "app_records",
  collection: "companies",
  chunkIndex: 0,
  records: [{ recordId: "company-1", ownerUserId: null, payload: { id: "company-1", name: "Company" } }],
};
const userChunk: MigrationImportChunk = {
  chunkKey: "users:users:0",
  target: "users",
  collection: "users",
  chunkIndex: 0,
  records: [{ recordId: "new-user", ownerUserId: null, payload: { id: "new-user" } }],
};

async function makeManifest(chunks: MigrationImportChunk[]) {
  const plan: MigrationImportPlan = {
    valid: true,
    totalRecordCount: chunks.reduce((sum, chunk) => sum + chunk.records.length, 0),
    chunks,
    countsByCollection: {},
    issues: [],
  };
  return buildMigrationImportManifest(plan, sourceDigest);
}

class FakeStatement {
  values: unknown[] = [];
  constructor(readonly query: string, private readonly state: any) {}
  bind(...values: unknown[]): this { this.values = values; return this; }
  async first<T>(): Promise<T | null> {
    if (this.query.includes("FROM sessions s JOIN users u")) return actor as T;
    if (this.query.includes("SELECT b.status, b.source_digest, b.summary_json")) {
      return { status: this.state.status, source_digest: sourceDigest, summary_json: JSON.stringify({ recordCount: this.state.manifest.totalRecordCount }), manifest_json: JSON.stringify(this.state.manifest) } as T;
    }
    if (this.query.includes("SELECT b.status, b.started_by, b.source_digest, s.manifest_json")) {
      return { status: this.state.status, started_by: "cloud-admin", source_digest: sourceDigest, manifest_json: JSON.stringify(this.state.manifest) } as T;
    }
    if (this.query.includes("SELECT received_digest, record_count FROM migration_import_chunks")) {
      return this.state.receipt as T | null;
    }
    return null;
  }
  async all<T>(): Promise<{ results?: T[] }> {
    if (this.query.includes("SELECT chunk_key, received_digest, record_count")) {
      return { results: this.state.receipts as T[] };
    }
    return { results: [] };
  }
  async run(): Promise<{ success: boolean; meta?: { changes?: number } }> {
    return { success: true, meta: { changes: 1 } };
  }
}

function makeEnv(state: any): Env {
  return {
    APP_ORIGIN: "https://owtrackers.example",
    DB: {
      prepare: (query: string) => new FakeStatement(query, state),
      async batch(statements: FakeStatement[]) {
        state.batchCalls += 1;
        if (state.batchError) throw new Error(String(state.batchError));
        const receipt = statements.find((statement) => statement.query.includes("INSERT INTO migration_import_chunks"));
        assert.ok(receipt);
        state.receipt = {
          received_digest: String(receipt!.values[2]),
          record_count: Number(receipt!.values[3]),
        };
        state.receipts.push({
          chunk_key: String(receipt!.values[1]),
          received_digest: String(receipt!.values[2]),
          record_count: Number(receipt!.values[3]),
        });
        return statements.map(() => ({ success: true, meta: { changes: 1 } }));
      },
    },
  } as unknown as Env;
}

function request(chunk: MigrationImportChunk, digest: string) {
  return new Request("https://owtrackers.example/api/migration/chunk", {
    method: "POST",
    headers: {
      origin: "https://owtrackers.example",
      cookie: `__Host-owtrackers_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ batchId: "batch-1", chunk, contentDigest: digest }),
  });
}

test("chunk route validates manifest and commits the chunk with its durable receipt", async () => {
  const manifest = await makeManifest([appChunk]);
  const state = { status: "running", manifest, receipt: null, receipts: [], batchCalls: 0 };
  const expected = manifest.chunks[0];
  const response = await worker.fetch(request(appChunk, expected.contentDigest), makeEnv(state));
  assert.equal(response.status, 200);
  const body = await response.json() as { status: string; chunkKey: string };
  assert.equal(body.status, "imported");
  assert.equal(body.chunkKey, appChunk.chunkKey);
  assert.equal(state.batchCalls, 1);
  assert.equal(state.receipt?.record_count, 1);
});

test("chunk route rejects a digest that differs from the persisted manifest", async () => {
  const manifest = await makeManifest([appChunk]);
  const state = { status: "running", manifest, receipt: null, receipts: [], batchCalls: 0 };
  const response = await worker.fetch(request(appChunk, "f".repeat(64)), makeEnv(state));
  assert.equal(response.status, 409);
  assert.equal(state.batchCalls, 0);
});

test("chunk route requires all new-user chunks before dependent app records", async () => {
  const manifest = await makeManifest([userChunk, appChunk]);
  const state = { status: "running", manifest, receipt: null, receipts: [], batchCalls: 0 };
  const appExpected = manifest.chunks.find((item) => item.chunkKey === appChunk.chunkKey)!;
  const response = await worker.fetch(request(appChunk, appExpected.contentDigest), makeEnv(state));
  assert.equal(response.status, 409);
  const body = await response.json() as { error: string };
  assert.equal(body.error, "user_chunks_required_first");
  assert.equal(state.batchCalls, 0);
});

test("chunk route returns an identical receipt without writing twice", async () => {
  const manifest = await makeManifest([appChunk]);
  const expected = manifest.chunks[0];
  const state = {
    status: "running", manifest,
    receipt: { received_digest: expected.contentDigest, record_count: expected.recordCount },
    receipts: [{ chunk_key: expected.chunkKey, received_digest: expected.contentDigest, record_count: expected.recordCount }],
    batchCalls: 0,
  };
  const response = await worker.fetch(request(appChunk, expected.contentDigest), makeEnv(state));
  assert.equal(response.status, 200);
  const body = await response.json() as { status: string };
  assert.equal(body.status, "already_imported");
  assert.equal(state.batchCalls, 0);
});

test("migration state reports acknowledged chunks and remaining record counts", async () => {
  const manifest = await makeManifest([appChunk]);
  const expected = manifest.chunks[0];
  const state = {
    status: "running", manifest,
    receipt: { received_digest: expected.contentDigest, record_count: expected.recordCount },
    receipts: [{ chunk_key: expected.chunkKey, received_digest: expected.contentDigest, record_count: expected.recordCount, imported_at: "2026-12-24T10:00:00.000Z" }],
    batchCalls: 0,
  };
  const request = new Request("https://owtrackers.example/api/migration/state?batchId=batch-1", {
    method: "GET",
    headers: { origin: "https://owtrackers.example", cookie: `__Host-owtrackers_session=${token}` },
  });
  const response = await worker.fetch(request, makeEnv(state));
  assert.equal(response.status, 200);
  const body = await response.json() as { status: string; importedRecordCount: number; importedChunkCount: number; chunkCount: number };
  assert.equal(body.status, "running");
  assert.equal(body.importedRecordCount, 1);
  assert.equal(body.importedChunkCount, 1);
  assert.equal(body.chunkCount, 1);
});

test("chunk route reports a safe conflict when a destination row already exists", async () => {
  const manifest = await makeManifest([appChunk]);
  const state = {
    status: "running", manifest, receipt: null, receipts: [], batchCalls: 0,
    batchError: "UNIQUE constraint failed: app_records.collection, app_records.record_id",
  };
  const expected = manifest.chunks[0];
  const response = await worker.fetch(request(appChunk, expected.contentDigest), makeEnv(state));
  assert.equal(response.status, 409);
  const body = await response.json() as { error: string };
  assert.equal(body.error, "import_record_conflict");
  assert.equal(state.receipts.length, 0);
});
