import assert from "node:assert/strict";
import test from "node:test";
import { buildMigrationImportPlan } from "../cloudflare/worker/migration-import-plan";

const hash = "a".repeat(32) + "$" + "b".repeat(64);
const mapping = { "local-admin": "cloud-admin", "local-agent": "cloud-agent" };
const newUsers = new Set(["cloud-agent"]);

function backup() {
  return {
    owtrackers_accounts_v2: [
      { id: "local-admin", username: "oldadmin", fullName: "Old Admin", role: "admin", isPrimaryAdmin: true, passwordHash: hash, accountStatus: "actif" },
      { id: "local-agent", username: "agent.one", matricule: "AG-001", email: "one@example.test", fullName: "Agent One", role: "employee", isPrimaryAdmin: false, passwordHash: hash, accountStatus: "actif", teamId: "team-1", supervisorId: "local-admin", plannedStart: "08:30", plannedEnd: "17:30", restDays: [] },
    ],
    owtrackers_teams_v2: [{ id: "team-1", name: "Team 1", supervisorId: "local-admin", defaultCompanyId: "company-1" }],
    owtrackers_companies_v1: [{ id: "company-1", name: "Company", archived: false, createdAt: "2026-01-01" }],
    owtrackers_tasks_v1: [{ id: "task-1", name: "Task", archived: false, createdAt: "2026-01-01" }],
    owtrackers_schedules_v2: [{ userId: "local-agent", employeeName: "Agent One", matricule: "AG-001", teamId: "team-1", teamName: "Team 1", plannedStart: "08:30", plannedEnd: "17:30", restDays: [], isCustom: false }],
    "owtrackers_activities_v3_local-agent": [{ id: "activity-1", userId: "local-agent", type: "traitement" }],
    "owtrackers_shift_v2_local-agent": { userId: "local-agent", serviceStatus: "present", activeTimer: null },
    owtrackers_admin_config_v1: { id: "untrusted-source-id", lunchBreakMinutes: 60, morningBreakMinutes: 15, afternoonBreakMinutes: 15, lateToleranceMinutes: 5 },
    owtrackers_company_task_map_v1: { "company-1": ["task-1"] },
    owtrackers_planning_day_counts_v1: { "2026-12-24": 10 },
    owtrackers_supervisor_perms_v1: ["manage:quality"],
    owtrackers_planning_access_users_v1: ["local-agent"],
  };
}

test("builds deterministic chunks, preserves business IDs and maps user owners", () => {
  const source = backup();
  const original = JSON.stringify(source);
  const plan = buildMigrationImportPlan(source, mapping, newUsers, 2);
  assert.equal(plan.valid, true, JSON.stringify(plan.issues));
  assert.equal(JSON.stringify(source), original);
  const userChunk = plan.chunks.find((chunk) => chunk.target === "users");
  assert.ok(userChunk);
  assert.deepEqual(userChunk.records.map((record) => record.recordId), ["cloud-agent"]);
  const schedule = plan.chunks.find((chunk) => chunk.collection === "schedules")?.records[0];
  assert.equal(schedule?.recordId, "cloud-agent");
  assert.equal(schedule?.ownerUserId, "cloud-agent");
  assert.equal("id" in (schedule?.payload ?? {}), false);
  const activity = plan.chunks.find((chunk) => chunk.collection === "activities")?.records[0];
  assert.equal(activity?.recordId, "activity-1");
  assert.equal(activity?.ownerUserId, "cloud-agent");
  const shift = plan.chunks.find((chunk) => chunk.collection === "shift_states")?.records[0];
  assert.equal(shift?.recordId, "cloud-agent");
  assert.equal(shift?.ownerUserId, "cloud-agent");
  const access = plan.chunks.find((chunk) => chunk.target === "planning_access")?.records[0];
  assert.equal(access?.recordId, "cloud-agent");
  assert.equal(access?.payload.enabled, 1);
  assert.ok(plan.chunks.every((chunk) => chunk.records.length <= 2));
});

test("existing users and primary administrator are never emitted as user writes", () => {
  const plan = buildMigrationImportPlan(backup(), mapping, new Set());
  assert.equal(plan.valid, true, JSON.stringify(plan.issues));
  assert.equal(plan.chunks.some((chunk) => chunk.target === "users"), false);
});

test("rejects a new account without a usable password hash", () => {
  const source = backup();
  (source.owtrackers_accounts_v2[1] as any).passwordHash = "";
  const plan = buildMigrationImportPlan(source, mapping, newUsers);
  assert.equal(plan.valid, false);
  assert.ok(plan.issues.some((issue) => issue.code === "NEW_ACCOUNT_NOT_IMPORTABLE"));
});

test("rejects duplicate activity IDs across different per-user keys", () => {
  const source = backup() as any;
  source.owtrackers_accounts_v2.push({
    id: "local-agent-2", username: "agent.two", fullName: "Agent Two", role: "employee",
    isPrimaryAdmin: false, passwordHash: hash, accountStatus: "actif",
  });
  source["owtrackers_activities_v3_local-agent-2"] = [{ id: "activity-1", userId: "local-agent-2", type: "traitement" }];
  const plan = buildMigrationImportPlan(source, {
    ...mapping, "local-agent-2": "cloud-agent-2",
  }, new Set(["cloud-agent", "cloud-agent-2"]));
  assert.equal(plan.valid, false);
  assert.ok(plan.issues.some((issue) => issue.code === "DUPLICATE_IMPORT_RECORD_ID"));
});

test("rejects malformed PBKDF2 salt and digest in a new account", () => {
  const source = backup();
  (source.owtrackers_accounts_v2[1] as any).passwordHash =
    "pbkdf2$310000$not-a-valid-salt$not-a-valid-digest";
  const plan = buildMigrationImportPlan(source, mapping, newUsers);
  assert.equal(plan.valid, false);
  assert.ok(plan.issues.some((issue) => issue.code === "NEW_ACCOUNT_NOT_IMPORTABLE"));
});

test("preserves and imports manual planning rows with their human-readable fields", () => {
  const source = backup() as any;
  source.owtrackers_planning_manual_rows_v1 = [{
    id: "manual-row-1",
    weekStartYmd: "2026-12-21",
    dateYmd: "2026-12-24",
    slotIndex: 1,
    matricule: "AG-001",
    employeeName: "Agent One",
    startTime: "08:00",
    endTime: "12:00",
    motif: "Remplacement",
    remplacant: "Agent Two",
    updatedAt: "2026-12-24T08:00:00.000Z",
    updatedByName: "Manager",
  }];
  const plan = buildMigrationImportPlan(source, mapping, newUsers);
  assert.equal(plan.valid, true, JSON.stringify(plan.issues));
  const row = plan.chunks.find((chunk) => chunk.collection === "planning_manual_rows")?.records[0];
  assert.equal(row?.recordId, "manual-row-1");
  assert.equal(row?.ownerUserId, null);
  assert.equal(row?.payload.employeeName, "Agent One");
  assert.equal(row?.payload.updatedByName, "Manager");
});

test("normalizes global settings into stable, reversible bootstrap records", () => {
  const plan = buildMigrationImportPlan(backup(), mapping, newUsers);
  assert.equal(plan.valid, true, JSON.stringify(plan.issues));

  const globalConfig = plan.chunks.find((chunk) => chunk.collection === "admin_config")?.records[0];
  assert.equal(globalConfig?.recordId, "__global__");
  assert.equal(globalConfig?.payload.id, "__global__");
  assert.equal(globalConfig?.payload.lunchBreakMinutes, 60);

  const companyTasks = plan.chunks.find((chunk) => chunk.collection === "company_task_map")?.records[0];
  assert.equal(companyTasks?.recordId, "company-1");
  assert.deepEqual(companyTasks?.payload.taskIds, ["task-1"]);

  const dayCount = plan.chunks.find((chunk) => chunk.collection === "planning_day_counts")?.records[0];
  assert.equal(dayCount?.recordId, "2026-12-24");
  assert.equal(dayCount?.payload.count, 10);
});

test("rejects schedule rows without a userId key even if they contain a legacy id", () => {
  const source = backup();
  source.owtrackers_schedules_v2 = [{ id: "legacy-schedule-id", teamId: "team-1" }] as unknown as typeof source.owtrackers_schedules_v2;
  const plan = buildMigrationImportPlan(source, mapping, newUsers);
  assert.equal(plan.valid, false);
  assert.ok(plan.issues.some((issue) => issue.code === "SCHEDULE_USER_ID_REQUIRED"));
});


test("imports only configurable supervisor rights from the full legacy role baseline", () => {
  const source = backup();
  source.owtrackers_supervisor_perms_v1 = [
    "view:own_profile",
    "view:management_dashboard",
    "manage:employees",
    "manage:schedules",
    "manage:leaves",
    "view:projects",
    "manage:quality",
    "view:objectives_stats",
    "approve:outings",
  ];
  const plan = buildMigrationImportPlan(source, mapping, newUsers);
  assert.equal(plan.valid, true, JSON.stringify(plan.issues));
  const permissions = plan.chunks.find((chunk) => chunk.target === "supervisor_permissions");
  assert.equal(permissions?.records.length, 6);
  const enabled = permissions?.records
    .filter((record) => record.payload.enabled === 1)
    .map((record) => record.recordId);
  assert.deepEqual(enabled, [
    "manage:employees",
    "manage:schedules",
    "manage:quality",
    "view:objectives_stats",
    "approve:outings",
  ]);
});

test("rejects unknown values in stored supervisor permissions", () => {
  const source = backup();
  source.owtrackers_supervisor_perms_v1 = ["manage:unknown"] as any;
  const plan = buildMigrationImportPlan(source, mapping, newUsers);
  assert.equal(plan.valid, false);
  assert.ok(plan.issues.some((issue) => issue.code === "INVALID_SUPERVISOR_PERMISSIONS"));
});


test("preserves disabled and archived account states for newly imported users", () => {
  for (const accountStatus of ["desactive", "archive"] as const) {
    const source = backup();
    (source.owtrackers_accounts_v2[1] as any).accountStatus = accountStatus;
    const plan = buildMigrationImportPlan(source, mapping, newUsers);
    assert.equal(plan.valid, true, JSON.stringify(plan.issues));
    const user = plan.chunks.find((chunk) => chunk.target === "users")?.records[0];
    assert.equal(user?.payload.account_status, accountStatus);
  }
});
