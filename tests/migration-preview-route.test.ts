import assert from "node:assert/strict";
import test from "node:test";
import worker, { type Env } from "../cloudflare/worker/index";

const token = "B".repeat(43);
const sessionUser = {
  id: "cloud-admin", username: "cloudadmin", username_normalized: "cloudadmin",
  matricule: null, matricule_normalized: null, email: "admin@example.test",
  email_normalized: "admin@example.test", full_name: "Cloud Admin", role: "admin",
  account_status: "actif", is_primary_admin: 1, password_hash: "private", profile_json: "{}",
};
const destinationUsers = [
  { id: "cloud-admin", username: "cloudadmin", matricule: null, email: "admin@example.test", role: "admin", is_primary_admin: 1 },
  { id: "cloud-agent", username: "agent.one", matricule: "AG-001", email: "one@example.test", role: "employee", is_primary_admin: 0 },
];

class FakeStatement {
  constructor(private readonly query: string) {}
  bind(..._values: unknown[]): this { return this; }
  async first<T>(): Promise<T | null> {
    if (this.query.includes("FROM sessions s JOIN users u")) return sessionUser as T;
    return null;
  }
  async all<T>(): Promise<{ results?: T[] }> {
    if (this.query.includes("SELECT id, username, matricule, email, role, is_primary_admin FROM users")) {
      return { results: destinationUsers as T[] };
    }
    return { results: [] };
  }
  async run(): Promise<{ success: boolean; meta?: { changes?: number } }> {
    throw new Error("Migration preview must not write to D1");
  }
}

function testEnv(): Env {
  return {
    APP_ORIGIN: "https://owtrackers.example",
    DB: { prepare: (query: string) => new FakeStatement(query) },
  } as unknown as Env;
}

test("server migration preview reports account matches without writing or replacing primary admin", async () => {
  const backup = {
    format: "owtrackers-local-backup",
    version: 1,
    app: "OWTrackers",
    createdAt: "2026-12-24T10:00:00.000Z",
    sourceOrigin: "https://old-owtrackers.example",
    entries: {
      owtrackers_accounts_v2: [
        { id: "local-admin", username: "oldadmin", email: "oldadmin@example.test", fullName: "Old Admin", role: "admin", isPrimaryAdmin: true, passwordHash: "a".repeat(32) + "$" + "b".repeat(64) },
        { id: "local-agent", username: "agent.one", matricule: "AG-001", email: "one@example.test", fullName: "Agent One", role: "employee", isPrimaryAdmin: false, passwordHash: "c".repeat(32) + "$" + "d".repeat(64) },
      ],
      owtrackers_teams_v2: [{ id: "team-1", name: "Team 1", supervisorId: "local-admin" }],
      owtrackers_schedules_v2: [{ userId: "local-agent", employeeName: "Agent One", matricule: "AG-001", teamId: "team-1", teamName: "Team 1", plannedStart: "08:30", plannedEnd: "17:30", restDays: [], isCustom: false }],
      owtrackers_supervisor_perms_v1: ["manage:quality", "approve:outings"],
      owtrackers_planning_access_users_v1: ["local-agent"],
      owtrackers_planning_day_counts_v1: { "2026-12-24": 10 },
    },
    summary: { keyCount: 6, recordCount: 8, jsonBytes: 1000 },
  };
  const request = new Request("https://owtrackers.example/api/migration/preview", {
    method: "POST",
    headers: {
      origin: "https://owtrackers.example",
      cookie: `__Host-owtrackers_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(backup),
  });
  const response = await worker.fetch(request, testEnv());
  assert.equal(response.status, 200);
  const body = await response.json() as {
    previewOnly: boolean;
    writesPerformed: boolean;
    valid: boolean;
    errors: string[];
    readyForImport: boolean;
    accountReconciliation: {
      safeToPrepare: boolean;
      requiresPrimaryAdminConfirmation: boolean;
      items: Array<{ sourceUserId: string; targetUserId?: string; status: string; passwordStrategy: string }>;
    };
    remappingPlan: { valid: boolean; remappedUserCount: number; issues: Array<{ code: string; path: string }>; primaryAdminMappingRequiresConfirmation: boolean };
    relationshipReport: { valid: boolean; checkedReferenceCount: number; issues: Array<{ code: string; path: string }> };
    importPlan: { valid: boolean; totalRecordCount: number; countsByCollection: Record<string, number>; issues: Array<{ code: string; path: string }> };
  };
  assert.equal(body.previewOnly, true);
  assert.equal(body.writesPerformed, false);
  assert.equal(body.valid, false);
  assert.ok(body.errors.some((error) => error.startsWith("MISSING_STATIC_KEY:")));
  assert.equal(body.readyForImport, false);
  assert.equal(body.accountReconciliation.safeToPrepare, false);
  assert.equal(body.accountReconciliation.requiresPrimaryAdminConfirmation, true);
  assert.equal(body.accountReconciliation.items[0].targetUserId, "cloud-admin");
  assert.equal(body.accountReconciliation.items[0].status, "primary_admin_confirmation_required");
  assert.equal(body.accountReconciliation.items[0].passwordStrategy, "preserve_destination");
  assert.equal(body.accountReconciliation.items[1].targetUserId, "cloud-agent");
  assert.equal(body.accountReconciliation.items[1].status, "match_existing");
  assert.equal(body.accountReconciliation.items[1].passwordStrategy, "preserve_destination");
  assert.equal(body.remappingPlan.valid, true, JSON.stringify(body.remappingPlan.issues));
  assert.equal(body.remappingPlan.remappedUserCount, 2);
  assert.equal(body.remappingPlan.primaryAdminMappingRequiresConfirmation, true);
  assert.equal(body.relationshipReport.valid, true, JSON.stringify(body.relationshipReport.issues));
  assert.equal(body.relationshipReport.checkedReferenceCount, 4);
  assert.equal(body.importPlan.valid, true, JSON.stringify(body.importPlan.issues));
  assert.ok(body.importPlan.totalRecordCount > 0);
  assert.ok(body.importPlan.countsByCollection["app_records:planning_day_counts"] === 1);
  assert.equal("chunks" in body.importPlan, false, "preview must not expose payloads or password hashes");
});

test("preview blocks import readiness when dry-run conversion finds an invalid planning date", async () => {
  const backup = {
    format: "owtrackers-local-backup",
    version: 1,
    app: "OWTrackers",
    createdAt: "2026-12-24T10:00:00.000Z",
    sourceOrigin: "https://old-owtrackers.example",
    entries: {
      owtrackers_accounts_v2: [
        { id: "local-admin", username: "oldadmin", email: "oldadmin@example.test", fullName: "Old Admin", role: "admin", isPrimaryAdmin: true, passwordHash: "a".repeat(32) + "$" + "b".repeat(64) },
        { id: "local-agent", username: "agent.one", matricule: "AG-001", email: "one@example.test", fullName: "Agent One", role: "employee", isPrimaryAdmin: false, passwordHash: "c".repeat(32) + "$" + "d".repeat(64) },
      ],
      owtrackers_planning_day_counts_v1: { "not-a-date": 10 },
    },
    summary: { keyCount: 2, recordCount: 3, jsonBytes: 1000 },
  };
  const request = new Request("https://owtrackers.example/api/migration/preview", {
    method: "POST",
    headers: {
      origin: "https://owtrackers.example",
      cookie: `__Host-owtrackers_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(backup),
  });
  const response = await worker.fetch(request, testEnv());
  assert.equal(response.status, 200);
  const body = await response.json() as {
    readyForImport: boolean;
    importPlan: { valid: boolean; issues: Array<{ code: string; path: string }> };
  };
  assert.equal(body.importPlan.valid, false);
  assert.ok(body.importPlan.issues.some((issue) => issue.code === "INVALID_PLANNING_DAY_COUNT"));
  assert.equal(body.readyForImport, false);
});

test("preview rejects schedule rows without userId instead of accepting a synthetic id", async () => {
  const backup = {
    format: "owtrackers-local-backup",
    version: 1,
    app: "OWTrackers",
    createdAt: "2026-12-24T10:00:00.000Z",
    sourceOrigin: "https://old-owtrackers.example",
    entries: {
      owtrackers_accounts_v2: [
        { id: "local-admin", username: "oldadmin", email: "oldadmin@example.test", fullName: "Old Admin", role: "admin", isPrimaryAdmin: true, passwordHash: "a".repeat(32) + "$" + "b".repeat(64) },
        { id: "local-agent", username: "agent.one", email: "one@example.test", fullName: "Agent One", role: "employee", isPrimaryAdmin: false, passwordHash: "c".repeat(32) + "$" + "d".repeat(64) },
      ],
      owtrackers_schedules_v2: [{ id: "synthetic-id", teamId: "team-1" }],
    },
    summary: { keyCount: 2, recordCount: 3, jsonBytes: 1000 },
  };
  const request = new Request("https://owtrackers.example/api/migration/preview", {
    method: "POST",
    headers: {
      origin: "https://owtrackers.example",
      cookie: `__Host-owtrackers_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(backup),
  });
  const response = await worker.fetch(request, testEnv());
  assert.equal(response.status, 200);
  const body = await response.json() as { valid: boolean; errors: string[] };
  assert.equal(body.valid, false);
  assert.ok(body.errors.some((error) => error.startsWith("MISSING_SCHEDULE_USER_ID:")));
});
