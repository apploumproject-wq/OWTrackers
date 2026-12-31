import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import worker, { type Env } from "../cloudflare/worker/index";
import { buildMigrationImportManifest } from "../cloudflare/worker/migration-import-manifest";
import { buildMigrationImportPlan } from "../cloudflare/worker/migration-import-plan";

const token = "B".repeat(43);
const emptyStaticEntries = {
  owtrackers_admin_config_v1: { lunchBreakMinutes: 60 },
  owtrackers_schedules_v2: [],
  owtrackers_outing_requests_v2: [],
  owtrackers_companies_v1: [],
  owtrackers_tasks_v1: [],
  owtrackers_company_task_map_v1: {},
  owtrackers_accounts_v2: [],
  owtrackers_teams_v2: [],
  owtrackers_supervisor_perms_v1: [],
  owtrackers_ref_times_v1: [],
  owtrackers_objectives_v2: [],
  owtrackers_qc_criteria_v1: [],
  owtrackers_qc_records_v2: [],
  owtrackers_correction_requests_v2: [],
  owtrackers_audit_logs_v2: [],
  owtrackers_projects_v1: [],
  owtrackers_form_templates_v1: [],
  owtrackers_leaves_v1: [],
  owtrackers_planning_manual_rows_v1: [],
  owtrackers_planning_day_counts_v1: {},
  owtrackers_planning_access_users_v1: [],
};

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
    ...emptyStaticEntries,
    owtrackers_accounts_v2: [
      { id: "local-admin", username: "oldadmin", email: "oldadmin@example.test", fullName: "Old Admin", role: "admin", isPrimaryAdmin: true, passwordHash: "a".repeat(32) + "$" + "b".repeat(64) },
    ],
  },
  summary: { keyCount: 21, recordCount: 2, jsonBytes: 1000 },
};

test("rollback rejects a backup whose digest differs from the stored migration before any deletion", async () => {
  let batchCalls = 0;
  const env = {
    APP_ORIGIN: "https://owtrackers.example",
    DB: {
      prepare(query: string) {
        return {
          query,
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

test("rollback route verifies the same backup and executes one atomic rollback batch", async () => {
  const validBackup = {
    format: "owtrackers-local-backup" as const,
    version: 1 as const,
    app: "OWTrackers" as const,
    createdAt: "2026-12-24T10:00:00.000Z",
    sourceOrigin: "https://old-owtrackers.example",
    entries: {
      ...emptyStaticEntries,
      owtrackers_accounts_v2: [
        { id: "local-admin", username: "oldadmin", email: "oldadmin@example.test", fullName: "Old Admin", role: "admin", isPrimaryAdmin: true, passwordHash: "a".repeat(32) + "$" + "b".repeat(64) },
      ],
      owtrackers_companies_v1: [{ id: "company-1", name: "Company" }],
    },
    summary: { keyCount: 21, recordCount: 3, jsonBytes: 1000 },
  };
  const digest = createHash("sha256").update(JSON.stringify(validBackup)).digest("hex");
  const mapping = { "local-admin": "cloud-admin" };
  const plan = buildMigrationImportPlan(validBackup.entries, mapping, new Set());
  assert.equal(plan.valid, true, JSON.stringify(plan.issues));
  const manifest = await buildMigrationImportManifest(plan, digest);
  const importedAt = "2026-12-24T10:30:00.000Z";
  const descriptor = manifest.chunks[0];
  const receipts = [{
    chunk_key: descriptor.chunkKey,
    received_digest: descriptor.contentDigest,
    record_count: descriptor.recordCount,
    imported_at: importedAt,
  }];
  let batchCalls = 0;
  let batchStatements: string[] = [];
  let currentStatus = "completed";
  const env = {
    APP_ORIGIN: "https://owtrackers.example",
    DB: {
      prepare(query: string) {
        return {
          query,
          bind() { return this; },
          async first<T>() {
            if (query.includes("FROM sessions s JOIN users u")) return actor as T;
            if (query.includes("SELECT b.status, b.started_by, b.source_digest")) {
              return {
                status: currentStatus,
                started_by: "cloud-admin",
                source_digest: digest,
                manifest_json: JSON.stringify(manifest),
                user_mapping_json: JSON.stringify(mapping),
                primary_admin_source_id: "local-admin",
                primary_admin_target_id: "cloud-admin",
              } as T;
            }
            if (query.includes("SELECT status FROM migration_batches WHERE id = ?")) {
              return { status: currentStatus } as T;
            }
            return null;
          },
          async all<T>() {
            if (query.includes("SELECT chunk_key, received_digest, record_count, imported_at")) {
              return { results: receipts as T[] };
            }
            return { results: [] as T[] };
          },
          async run() { return { success: true, meta: { changes: 1 } }; },
        };
      },
      async batch(statements: Array<{ query?: string }>) {
        batchCalls += 1;
        batchStatements = statements.map((item) => item.query ?? "");
        currentStatus = "rolled_back";
        return statements.map(() => ({ success: true }));
      },
    },
  } as unknown as Env;
  const request = new Request("https://owtrackers.example/api/migration/rollback", {
    method: "POST",
    headers: {
      origin: "https://owtrackers.example",
      cookie: `__Host-owtrackers_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ batchId: "batch-1", backup: validBackup, sourceDigest: digest }),
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  const body = await response.json() as { batchId: string; status: string; alreadyRolledBack: boolean };
  assert.deepEqual(body, { batchId: "batch-1", status: "rolled_back", alreadyRolledBack: false });
  assert.equal(batchCalls, 1);
  assert.ok(batchStatements.some((sql) => sql.startsWith("DELETE FROM app_records")));
  assert.ok(batchStatements.some((sql) => sql.includes("UPDATE migration_batches SET status = 'rolled_back'")));
});
