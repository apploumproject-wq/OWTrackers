import assert from "node:assert/strict";
import test from "node:test";
import { canAccessScopedRecord, resolveDataScope } from "../cloudflare/worker/data-scope.ts";

const accounts = [
  { id: "sup-a", role: "supervisor" as const, teamId: "team-a", supervisorId: "sup-a", accountStatus: "actif" },
  { id: "emp-a", role: "employee" as const, teamId: "team-a", supervisorId: "sup-a", accountStatus: "actif" },
  { id: "emp-b", role: "employee" as const, teamId: "team-b", supervisorId: "sup-b", accountStatus: "actif" },
  { id: "emp-mismatch", role: "employee" as const, teamId: "team-a", supervisorId: "sup-b", accountStatus: "actif" },
  { id: "emp-archived", role: "employee" as const, teamId: "team-a", supervisorId: "sup-a", accountStatus: "archive" },
  { id: "emp-disabled", role: "employee" as const, teamId: "team-a", supervisorId: "sup-a", accountStatus: "desactive" },
];
const teams = [
  { id: "team-a", supervisorId: "sup-a" },
  { id: "team-b", supervisorId: "sup-b" },
];

test("employee scope is limited to own records and own team", () => {
  const scope = resolveDataScope({ id: "emp-a", role: "employee", teamId: "team-a" }, accounts, teams);
  assert.equal(canAccessScopedRecord(scope, { userId: "emp-a", teamId: "team-a" }), true);
  assert.equal(canAccessScopedRecord(scope, { teamId: "team-a" }), false);
  assert.equal(canAccessScopedRecord(scope, { userId: "emp-b", teamId: "team-b" }), false);
  assert.equal(canAccessScopedRecord(scope, { userId: "emp-a", teamId: "team-b" }), false);
});

test("supervisor sees only accounts consistently assigned to supervised teams", () => {
  const scope = resolveDataScope({ id: "sup-a", role: "supervisor", teamId: "team-b" }, accounts, teams);
  assert.deepEqual([...scope.userIds].sort(), ["emp-a", "sup-a"]);
  assert.deepEqual([...scope.teamIds], ["team-a"]);
  assert.equal(canAccessScopedRecord(scope, { userId: "emp-a", teamId: "team-a" }), true);
  assert.equal(canAccessScopedRecord(scope, { userId: "emp-b", teamId: "team-b" }), false);
  assert.equal(canAccessScopedRecord(scope, { userId: "emp-mismatch", teamId: "team-a" }), false);
  assert.equal(canAccessScopedRecord(scope, { userId: "emp-archived", teamId: "team-a" }), false);
  assert.equal(canAccessScopedRecord(scope, { userId: "emp-disabled", teamId: "team-a" }), false);
});

test("manager keeps the existing multi-team company-wide perimeter", () => {
  const scope = resolveDataScope({ id: "mgr", role: "manager" }, accounts, teams);
  assert.equal(scope.unrestricted, true);
  assert.equal(canAccessScopedRecord(scope, { userId: "emp-b", teamId: "team-b" }), true);
});

test("admin has full data access", () => {
  const scope = resolveDataScope({ id: "admin", role: "admin" }, [], []);
  assert.equal(scope.unrestricted, true);
  assert.equal(canAccessScopedRecord(scope, { userId: "unknown", teamId: "unknown" }), true);
});

test("restricted roles cannot access unowned or unassigned records", () => {
  const scope = resolveDataScope({ id: "emp-a", role: "employee", teamId: "team-a" }, accounts, teams);
  assert.equal(canAccessScopedRecord(scope, {}), false);
  assert.equal(canAccessScopedRecord(scope, { teamId: "team-a" }), false);
});


test("inactive actors receive no scope even if their role would otherwise be unrestricted", () => {
  const adminScope = resolveDataScope({ id: "admin", role: "admin", accountStatus: "desactive" }, accounts, teams);
  assert.equal(adminScope.unrestricted, false);
  assert.equal(adminScope.userIds.size, 0);
  assert.equal(canAccessScopedRecord(adminScope, { userId: "emp-a", teamId: "team-a" }), false);

  const supervisorScope = resolveDataScope({ id: "sup-a", role: "supervisor", accountStatus: "archive" }, accounts, teams);
  assert.equal(supervisorScope.userIds.size, 0);
  assert.equal(supervisorScope.teamIds.size, 0);
});
