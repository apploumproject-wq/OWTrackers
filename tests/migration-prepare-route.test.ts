import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import worker, { type Env } from "../cloudflare/worker/index";

const token = "B".repeat(43);
const actor = {
  id: "cloud-admin", username: "cloudadmin", username_normalized: "cloudadmin",
  matricule: null, matricule_normalized: null, email: "admin@example.test",
  email_normalized: "admin@example.test", full_name: "Cloud Admin", role: "admin",
  account_status: "actif", is_primary_admin: 1, password_hash: "private", profile_json: "{}",
};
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

const destinationUsers = [
  { id: "cloud-admin", username: "cloudadmin", matricule: null, email: "admin@example.test", role: "admin", is_primary_admin: 1 },
  { id: "cloud-agent", username: "agent.one", matricule: "AG-001", email: "one@example.test", role: "employee", is_primary_admin: 0 },
];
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
      { id: "local-agent", username: "agent.one", matricule: "AG-001", email: "one@example.test", fullName: "Agent One", role: "employee", isPrimaryAdmin: false, passwordHash: "c".repeat(32) + "$" + "d".repeat(64) },
    ],
    owtrackers_teams_v2: [{ id: "team-1", name: "Team 1", supervisorId: "local-admin" }],
    owtrackers_schedules_v2: [{ id: "schedule-1", userId: "local-agent", teamId: "team-1" }],
  },
  summary: { keyCount: 21, recordCount: 5, jsonBytes: 1000 },
};
const digest = createHash("sha256").update(JSON.stringify(backup)).digest("hex");

class FakeStatement {
  private values: unknown[] = [];
  constructor(private readonly query: string, private readonly state: { acquired: boolean; existingBatch?: boolean; changeAfterAcquire?: boolean; blocked?: boolean; destinationConflict?: boolean; released?: boolean }) {}
  bind(...values: unknown[]): this { this.values = values; return this; }
  async first<T>(): Promise<T | null> {
    if (this.query.includes("FROM sessions s JOIN users u")) return actor as T;
    if (this.query.includes("SELECT status FROM migration_batches WHERE id = ?") && this.state.released) return { status: "rolled_back" } as T;
    if (this.query.includes("FROM migration_import_state WHERE batch_id")) {
      return this.state.existingBatch ? {
        user_mapping_json: JSON.stringify({ "local-admin": "cloud-admin", "local-agent": "cloud-agent" }),
        manifest_json: JSON.stringify({ schemaVersion: 1, sourceDigest: digest, totalRecordCount: 0, chunks: [] }),
      } as T : null;
    }
    if (this.query.includes("JOIN migration_import_state s ON s.batch_id = b.id WHERE b.source_digest")) {
      return this.state.existingBatch ? { id: "existing-migration", status: "failed" } as T : null;
    }
    if (this.query.includes("LEFT JOIN migration_import_state")) {
      return this.state.acquired
        ? { id: String(this.values[0]), status: "running", batch_id: String(this.values[0]) } as T
        : null;
    }
    return null;
  }
  async all<T>(): Promise<{ results?: T[] }> {
    if (this.query.includes("FROM app_records WHERE collection = ? AND record_id IN") && this.state.destinationConflict && this.values[0] === "teams") {
      return { results: [{ recordId: "team-1" }] as T[] };
    }
    if (this.query.includes("SELECT id, username, matricule, email, role, is_primary_admin FROM users")) {
      const changed = this.state.acquired && this.state.changeAfterAcquire;
      return { results: (changed ? [...destinationUsers, { id: "concurrent-user", username: "concurrent", matricule: null, email: null, role: "employee", is_primary_admin: 0 }] : destinationUsers) as T[] };
    }
    return { results: [] };
  }
  async run(): Promise<{ success: boolean; meta?: { changes?: number } }> {
    return { success: true, meta: { changes: 1 } };
  }
}

function makeEnv(state: { acquired: boolean; batchCalls: number; existingBatch?: boolean; changeAfterAcquire?: boolean; blocked?: boolean; destinationConflict?: boolean; released?: boolean }): Env {
  return {
    APP_ORIGIN: "https://owtrackers.example",
    DB: {
      prepare: (query: string) => new FakeStatement(query, state),
      async batch(statements: unknown[]) {
        state.batchCalls += 1;
        assert.equal(statements.length, 2);
        if (state.acquired && state.destinationConflict) state.released = true;
        else if (!state.blocked) state.acquired = true;
        const changes = state.blocked ? 0 : 1;
        return [{ success: true, meta: { changes } }, { success: true, meta: { changes } }];
      },
    },
  } as unknown as Env;
}

function makeRequest(overrides: Record<string, unknown> = {}) {
  const body = {
    backup,
    sourceDigest: digest,
    primaryAdminSourceId: "local-admin",
    primaryAdminTargetId: "cloud-admin",
    userMapping: { "local-admin": "cloud-admin", "local-agent": "cloud-agent" },
    ...overrides,
  };
  return new Request("https://owtrackers.example/api/migration/prepare", {
    method: "POST",
    headers: {
      origin: "https://owtrackers.example",
      cookie: `__Host-owtrackers_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

test("prepare acquires the migration lock only after explicit primary-admin and account mapping confirmation", async () => {
  const state = { acquired: false, batchCalls: 0 };
  const response = await worker.fetch(makeRequest(), makeEnv(state));
  assert.equal(response.status, 201, await response.clone().text());
  const body = await response.json() as { batchId: string; status: string; totalRecordCount: number; chunkCount: number };
  assert.equal(body.status, "running");
  assert.match(body.batchId, /^mig_[a-f0-9]{32}$/);
  assert.ok(body.totalRecordCount > 0);
  assert.ok(body.chunkCount > 0);
  assert.equal(state.batchCalls, 1);
});

test("prepare refuses an unconfirmed or mismatched primary administrator without writes", async () => {
  const state = { acquired: false, batchCalls: 0 };
  const response = await worker.fetch(makeRequest({ primaryAdminTargetId: "another-admin" }), makeEnv(state));
  assert.equal(response.status, 409);
  assert.equal(state.batchCalls, 0);
});

test("prepare refuses a digest that does not match the canonical backup", async () => {
  const state = { acquired: false, batchCalls: 0 };
  const response = await worker.fetch(makeRequest({ sourceDigest: "f".repeat(64) }), makeEnv(state));
  assert.equal(response.status, 409);
  assert.equal(state.batchCalls, 0);
});

test("prepare refuses an incomplete user mapping without writes", async () => {
  const state = { acquired: false, batchCalls: 0 };
  const response = await worker.fetch(makeRequest({ userMapping: { "local-admin": "cloud-admin" } }), makeEnv(state));
  assert.equal(response.status, 400);
  assert.equal(state.batchCalls, 0);
});

test("prepare resumes the existing same-digest batch without requiring a new mapping", async () => {
  const state = { acquired: false, batchCalls: 0, existingBatch: true };
  const response = await worker.fetch(makeRequest({ userMapping: undefined }), makeEnv(state));
  assert.equal(response.status, 200);
  const body = await response.json() as { batchId: string; status: string; resumed: boolean; userMapping: Record<string, string>; newUserTargetIds: string[] };
  assert.deepEqual(body, { batchId: "existing-migration", status: "failed", resumed: true, sourceDigest: digest, totalRecordCount: 0, chunkCount: 0, userMapping: { "local-admin": "cloud-admin", "local-agent": "cloud-agent" }, newUserTargetIds: [] });
  assert.equal(state.batchCalls, 0);
});

test("prepare leaves a failed blocking batch if destination accounts change during acquisition", async () => {
  const state = { acquired: false, batchCalls: 0, changeAfterAcquire: true };
  const response = await worker.fetch(makeRequest(), makeEnv(state));
  assert.equal(response.status, 409);
  const body = await response.json() as { error: string; status: string };
  assert.equal(body.error, "destination_changed_after_lock");
  assert.equal(body.status, "failed");
  assert.equal(state.batchCalls, 1);
});

test("prepare returns a conflict when another different migration owns the active slot", async () => {
  const state = { acquired: false, batchCalls: 0, blocked: true };
  const response = await worker.fetch(makeRequest(), makeEnv(state));
  assert.equal(response.status, 409);
  const body = await response.json() as { error: string };
  assert.equal(body.error, "migration_in_progress");
  assert.equal(state.batchCalls, 1);
});


test("prepare releases the untouched migration lock when insert-only destination keys already exist", async () => {
  const state = { acquired: false, batchCalls: 0, destinationConflict: true, released: false };
  const response = await worker.fetch(makeRequest(), makeEnv(state));
  assert.equal(response.status, 409);
  const body = await response.json() as {
    error: string; status: string; writesPerformed: boolean;
    conflicts: Array<{ target: string; collection: string; recordId: string }>;
  };
  assert.equal(body.error, "migration_destination_conflict");
  assert.equal(body.status, "rolled_back");
  assert.equal(body.writesPerformed, false);
  assert.deepEqual(body.conflicts, [{ target: "app_records", collection: "teams", recordId: "team-1" }]);
  assert.equal(state.batchCalls, 2);
  assert.equal(state.released, true);
});
