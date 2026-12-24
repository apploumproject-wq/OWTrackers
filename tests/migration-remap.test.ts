import assert from "node:assert/strict";
import test from "node:test";
import { remapMigrationUserIds } from "../cloudflare/worker/migration-remap";

const ids = { "local-admin": "cloud-admin", "local-sup": "cloud-sup", "local-agent": "cloud-agent" };

test("remaps known user references while preserving business record IDs and source data", () => {
  const source = {
    owtrackers_accounts_v2: [
      { id: "local-admin", role: "admin", supervisorId: "" },
      { id: "local-agent", role: "employee", supervisorId: "local-sup" },
    ],
    owtrackers_teams_v2: [{ id: "team-1", supervisorId: "local-sup" }],
    owtrackers_schedules_v2: [{ userId: "local-agent", teamId: "team-1" }],
    owtrackers_planning_access_users_v1: ["local-agent", "local-sup"],
    owtrackers_leaves_v1: [{
      id: "leave-1", employeeId: "local-agent", createdById: "local-agent",
      history: [{ id: "trace-1", actorId: "local-admin" }],
    }],
    owtrackers_projects_v1: [{
      id: "project-1", addedEmployeeIds: ["local-agent"],
      excludedEmployeeIds: ["local-sup"],
      formVersions: [{ id: "version-1", publishedById: "local-admin" }],
    }],
    "owtrackers_shift_v2_local-agent": { userId: "local-agent", serviceStatus: "present" },
    "owtrackers_activities_v3_local-agent": [{ id: "activity-1", userId: "local-agent" }],
  };
  const before = JSON.stringify(source);
  const result = remapMigrationUserIds(source, ids);
  assert.equal(result.valid, true, JSON.stringify(result.issues));
  assert.equal(JSON.stringify(source), before, "input must remain unchanged");
  assert.equal((result.entries.owtrackers_accounts_v2 as any[])[1].id, "cloud-agent");
  assert.deepEqual(result.entries.owtrackers_planning_access_users_v1, ["cloud-agent", "cloud-sup"]);
  assert.equal((result.entries.owtrackers_accounts_v2 as any[])[1].supervisorId, "cloud-sup");
  assert.equal((result.entries.owtrackers_teams_v2 as any[])[0].id, "team-1");
  assert.equal((result.entries.owtrackers_teams_v2 as any[])[0].supervisorId, "cloud-sup");
  assert.equal((result.entries.owtrackers_leaves_v1 as any[])[0].history[0].actorId, "cloud-admin");
  assert.equal((result.entries.owtrackers_projects_v1 as any[])[0].id, "project-1");
  assert.equal((result.entries.owtrackers_projects_v1 as any[])[0].formVersions[0].publishedById, "cloud-admin");
  assert.ok("owtrackers_shift_v2_cloud-agent" in result.entries);
  assert.ok("owtrackers_activities_v3_cloud-agent" in result.entries);
  assert.equal((result.entries["owtrackers_activities_v3_cloud-agent"] as any[])[0].id, "activity-1");
});

test("unmapped required references block the plan without guessing", () => {
  const result = remapMigrationUserIds({
    owtrackers_schedules_v2: [{ userId: "missing-user" }],
  }, ids);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.code === "UNMAPPED_USER_REFERENCE" && issue.sourceUserId === "missing-user"));
});

test("per-user storage key collisions are reported and never merged", () => {
  const result = remapMigrationUserIds({
    "owtrackers_shift_v2_local-agent": { userId: "local-agent" },
    "owtrackers_shift_v2_cloud-agent": { userId: "cloud-agent" },
  }, ids);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.code === "USER_STORAGE_KEY_COLLISION"));
});

test("employee objectives remap scope IDs but team objectives retain their team IDs", () => {
  const result = remapMigrationUserIds({
    owtrackers_objectives_v2: [
      { id: "obj-1", scopeType: "employee", scopeId: "local-agent" },
      { id: "obj-2", scopeType: "team", scopeId: "team-1" },
    ],
  }, ids);
  assert.equal(result.valid, true);
  const rows = result.entries.owtrackers_objectives_v2 as any[];
  assert.equal(rows[0].scopeId, "cloud-agent");
  assert.equal(rows[1].scopeId, "team-1");
});


test("many-to-one user mappings are rejected to prevent identity merging", () => {
  const result = remapMigrationUserIds({}, {
    "local-agent": "cloud-agent",
    "local-supervisor": "cloud-agent",
  });
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.code === "DUPLICATE_TARGET_USER_MAPPING"));
});


test("unassigned team supervisors remain blank while unknown non-empty IDs are rejected", () => {
  const valid = remapMigrationUserIds({
    owtrackers_teams_v2: [{ id: "team-empty", supervisorId: "" }],
  }, ids);
  assert.equal(valid.valid, true);
  assert.equal((valid.entries.owtrackers_teams_v2 as any[])[0].supervisorId, "");

  const invalid = remapMigrationUserIds({
    owtrackers_teams_v2: [{ id: "team-unknown", supervisorId: "unknown-user" }],
  }, ids);
  assert.equal(invalid.valid, false);
  assert.ok(invalid.issues.some((issue) => issue.code === "UNMAPPED_USER_REFERENCE"));
});


test("preserves reviewer display names when remapping user IDs", () => {
  const result = remapMigrationUserIds({
    owtrackers_outing_requests_v2: [{ userId: "local-agent", reviewedBy: "Sophie Martin" }],
    owtrackers_correction_requests_v2: [{ employeeId: "local-agent", reviewedBy: "Jean Dupont" }],
  }, ids);
  assert.equal(result.valid, true, JSON.stringify(result.issues));
  assert.equal((result.entries.owtrackers_outing_requests_v2 as any[])[0].reviewedBy, "Sophie Martin");
  assert.equal((result.entries.owtrackers_correction_requests_v2 as any[])[0].reviewedBy, "Jean Dupont");
});
