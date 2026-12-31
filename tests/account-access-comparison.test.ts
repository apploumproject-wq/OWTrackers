import assert from "node:assert/strict";
import test from "node:test";
import { compareAccountsAndAccess, extractEnabledNonAdminPlanningAccessIds } from "../src/services/accountAccessComparison";

const base = {
  id: "local-admin",
  username: "admin",
  matricule: undefined,
  email: "admin@example.test",
  fullName: "Primary Admin",
  role: "admin",
  accountStatus: "actif",
  isPrimaryAdmin: true,
  passwordHash: "local-secret-hash",
  site: "Direction",
  teamId: "",
  supervisorId: "",
  restDays: ["Dimanche", "Samedi"],
};

function input(overrides: Record<string, unknown> = {}) {
  return {
    localAccounts: [base],
    cloudflareAccounts: [{
      ...base,
      id: "cloud-admin",
      passwordHash: "different-secret-hash",
      restDays: ["Samedi", "Dimanche"],
    }],
    sourceToTargetUserIds: { "local-admin": "cloud-admin" },
    localSupervisorPermissions: ["manage:employees", "manage:quality"],
    cloudflareSupervisorPermissions: ["manage:quality", "manage:employees"],
    localPlanningAccessUserIds: ["local-admin"],
    cloudflarePlanningAccessUserIds: [],
    ...overrides,
  };
}

test("account comparison uses explicit ID mapping and ignores credential fields", () => {
  const result = compareAccountsAndAccess(input());
  assert.equal(result.complete, true);
  assert.equal(result.accounts.matched, 1);
  assert.deepEqual(result.accounts.different, []);
  assert.equal(result.accounts.primaryAdmin.mappingMatches, true);
  assert.equal(result.supervisorPermissions.equal, true);
  assert.equal(result.planningAccess.equal, true);
});

test("account supervisor references are compared after explicit user ID remapping", () => {
  const localAdmin = { ...base, id: "local-admin" };
  const cloudAdmin = { ...base, id: "cloud-admin" };
  const result = compareAccountsAndAccess(input({
    localAccounts: [
      localAdmin,
      { ...base, id: "local-supervisor", username: "supervisor", role: "supervisor", isPrimaryAdmin: false },
      { ...base, id: "local-employee", username: "employee", role: "employee", isPrimaryAdmin: false, supervisorId: "local-supervisor" },
    ],
    cloudflareAccounts: [
      cloudAdmin,
      { ...base, id: "cloud-supervisor", username: "supervisor", role: "supervisor", isPrimaryAdmin: false },
      { ...base, id: "cloud-employee", username: "employee", role: "employee", isPrimaryAdmin: false, supervisorId: "cloud-supervisor" },
    ],
    sourceToTargetUserIds: {
      "local-admin": "cloud-admin",
      "local-supervisor": "cloud-supervisor",
      "local-employee": "cloud-employee",
    },
    localPlanningAccessUserIds: [],
    cloudflarePlanningAccessUserIds: [],
  }));
  assert.equal(result.complete, true);
  assert.equal(result.accounts.matched, 3);
  assert.deepEqual(result.accounts.different, []);
});

test("unmapped account supervisor references make reconciliation incomplete", () => {
  const result = compareAccountsAndAccess(input({
    localAccounts: [{ ...base, supervisorId: "missing-local-supervisor" }],
  }));
  assert.equal(result.complete, false);
  assert.ok(result.issues.some((issue) =>
    issue.code === "ACCOUNT_SUPERVISOR_ID_UNMAPPED" && issue.field === "supervisorId"
  ));
});

test("account status and business profile differences are reported", () => {
  const result = compareAccountsAndAccess(input({
    cloudflareAccounts: [{
      ...base,
      id: "cloud-admin",
      accountStatus: "desactive",
      site: "Autre site",
    }],
  }));
  assert.deepEqual(result.accounts.different, [{
    id: "cloud-admin",
    fields: ["accountStatus", "site"],
  }]);
});

test("unmapped local account and planning access prevent a complete result", () => {
  const result = compareAccountsAndAccess(input({
    localAccounts: [
      base,
      { ...base, id: "local-employee", username: "employee", role: "employee", isPrimaryAdmin: false },
    ],
    localPlanningAccessUserIds: ["local-employee"],
    sourceToTargetUserIds: {},
  }));
  assert.equal(result.complete, false);
  assert.ok(result.issues.some((issue) => issue.code === "ACCOUNT_ID_UNMAPPED"));
  assert.ok(result.issues.some((issue) => issue.code === "PLANNING_ACCESS_USER_UNMAPPED"));
});

test("missing and extra accounts are distinguished", () => {
  const result = compareAccountsAndAccess(input({
    localAccounts: [base, { ...base, id: "local-employee", isPrimaryAdmin: false, role: "employee" }],
    cloudflareAccounts: [{ ...base, id: "cloud-admin" }, {
      ...base, id: "cloud-extra", isPrimaryAdmin: false, role: "employee",
    }],
    sourceToTargetUserIds: { "local-admin": "cloud-admin", "local-employee": "cloud-employee" },
    localPlanningAccessUserIds: [],
    cloudflarePlanningAccessUserIds: [],
  }));
  assert.deepEqual(result.accounts.missingInCloudflare, ["cloud-employee"]);
  assert.deepEqual(result.accounts.extraInCloudflare, ["cloud-extra"]);
});

test("local planning access ignores admins and inactive accounts", () => {
  const result = compareAccountsAndAccess(input({
    localAccounts: [
      base,
      { ...base, id: "local-employee", username: "employee", role: "employee", isPrimaryAdmin: false },
      { ...base, id: "local-archived", username: "archived", role: "employee", accountStatus: "archive", isPrimaryAdmin: false },
    ],
    cloudflareAccounts: [
      { ...base, id: "cloud-admin" },
      { ...base, id: "cloud-employee", username: "employee", role: "employee", isPrimaryAdmin: false },
      { ...base, id: "cloud-archived", username: "archived", role: "employee", accountStatus: "archive", isPrimaryAdmin: false },
    ],
    sourceToTargetUserIds: {
      "local-admin": "cloud-admin",
      "local-employee": "cloud-employee",
      "local-archived": "cloud-archived",
    },
    localPlanningAccessUserIds: ["local-admin", "local-employee", "local-archived"],
    cloudflarePlanningAccessUserIds: ["cloud-employee"],
  }));
  assert.equal(result.complete, true);
  assert.equal(result.planningAccess.equal, true);
  assert.deepEqual(result.planningAccess.missingInCloudflare, []);
  assert.deepEqual(result.planningAccess.extraInCloudflare, []);
});

test("orphaned local planning access entries make reconciliation incomplete", () => {
  const result = compareAccountsAndAccess(input({
    localPlanningAccessUserIds: ["missing-local-user"],
    cloudflarePlanningAccessUserIds: [],
  }));
  assert.equal(result.complete, false);
  assert.ok(result.issues.some((issue) =>
    issue.code === "PLANNING_ACCESS_ACCOUNT_MISSING" && issue.id === "missing-local-user"
  ));
});

test("supervisor permissions and planning access are compared independently", () => {
  const result = compareAccountsAndAccess(input({
    localAccounts: [
      base,
      { ...base, id: "local-employee", username: "employee", role: "employee", isPrimaryAdmin: false },
    ],
    sourceToTargetUserIds: { "local-admin": "cloud-admin", "local-employee": "cloud-employee" },
    localPlanningAccessUserIds: ["local-employee"],
    cloudflareSupervisorPermissions: ["manage:employees"],
    cloudflarePlanningAccessUserIds: [],
  }));
  assert.equal(result.supervisorPermissions.equal, false);
  assert.deepEqual(result.supervisorPermissions.missingInCloudflare, ["manage:quality"]);
  assert.equal(result.planningAccess.equal, false);
  assert.deepEqual(result.planningAccess.missingInCloudflare, ["cloud-employee"]);
});

test("primary administrator invariant is enforced", () => {
  const result = compareAccountsAndAccess(input({
    localAccounts: [{ ...base, isPrimaryAdmin: false }],
  }));
  assert.equal(result.accounts.primaryAdmin.localCount, 0);
  assert.equal(result.accounts.primaryAdmin.mappingMatches, false);
  assert.ok(result.issues.some((issue) => issue.code === "LOCAL_PRIMARY_ADMIN_COUNT"));
});


test("planning access projection ignores admin row flags and disabled users", () => {
  const result = extractEnabledNonAdminPlanningAccessIds([
    { id: "admin-1", role: "admin", enabled: false },
    { id: "employee-1", role: "employee", enabled: true },
    { id: "supervisor-1", role: "supervisor", enabled: false },
    { id: "manager-1", role: "manager", enabled: true },
  ]);
  assert.deepEqual(result.userIds, ["employee-1", "manager-1"]);
  assert.deepEqual(result.issues, []);
});

test("planning access projection rejects malformed and duplicate rows", () => {
  const result = extractEnabledNonAdminPlanningAccessIds([
    { id: "employee-1", role: "employee", enabled: true },
    { id: "employee-1", role: "employee", enabled: false },
    { id: "broken", role: "unknown", enabled: true },
  ]);
  assert.deepEqual(result.userIds, ["employee-1"]);
  assert.deepEqual(result.issues, [
    { code: "DUPLICATE_PLANNING_ACCESS_USER", id: "employee-1" },
    { code: "INVALID_PLANNING_ACCESS_USER" },
  ]);
});
