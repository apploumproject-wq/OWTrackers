import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUserProjectAssignmentStatements,
  type UserProjectAssignmentDatabase,
  type UserProjectAssignmentStatement,
  type UserProjectAssignmentRow,
} from "../cloudflare/worker/user-project-assignments";

const now = "2026-12-24T12:00:00.000Z";
const actor = { id: "admin-1", fullName: "Admin" };

function fakeDb() {
  const captured: Array<{ sql: string; values: unknown[] }> = [];
  const db: UserProjectAssignmentDatabase = {
    prepare(sql: string) {
      const statement: UserProjectAssignmentStatement = {
        bind(...values: unknown[]) {
          captured.push({ sql, values });
          return statement;
        },
      };
      return statement;
    },
  };
  return { db, captured };
}

function row(
  id: string,
  payload: Record<string, unknown>,
  updatedAt = "2026-12-24T11:00:00.000Z",
): UserProjectAssignmentRow {
  return { record_id: id, payload: JSON.stringify(payload), updated_at: updatedAt, owner_user_id: null };
}

test("reconciles team-inherited and explicit project assignments", () => {
  const { db, captured } = fakeDb();
  const rows = [
    row("team-project", {
      id: "team-project", active: true, assignedTeamIds: ["team-1"],
      addedEmployeeIds: [], excludedEmployeeIds: [],
    }),
    row("explicit-project", {
      id: "explicit-project", active: true, assignedTeamIds: [],
      addedEmployeeIds: [], excludedEmployeeIds: [],
    }),
    row("inactive-project", {
      id: "inactive-project", active: false, assignedTeamIds: [],
      addedEmployeeIds: [], excludedEmployeeIds: [],
    }),
  ];
  const plan = buildUserProjectAssignmentStatements(
    db,
    { id: "employee-1", fullName: "Employee One", matricule: "EMP-001", teamId: "team-1" },
    ["explicit-project"],
    rows,
    actor.id,
    now,
    ["audit-team", "audit-explicit"],
  );
  assert.deepEqual(plan.changedProjectIds, ["team-project", "explicit-project"]);
  assert.equal(plan.statements.length, 6);
  const teamAfter = JSON.parse(String(captured[0].values[0]));
  const explicitAfter = JSON.parse(String(captured[3].values[0]));
  assert.deepEqual(teamAfter.excludedEmployeeIds, ["employee-1"]);
  assert.deepEqual(teamAfter.addedEmployeeIds, []);
  assert.deepEqual(explicitAfter.addedEmployeeIds, ["employee-1"]);
  assert.deepEqual(explicitAfter.excludedEmployeeIds, []);
  assert.match(captured[0].sql, /updated_at = \?/);
  assert.match(captured[2].sql, /project\.assignments\.sync/);
});

test("rejects inactive or unknown requested projects and duplicate IDs", () => {
  const { db } = fakeDb();
  const rows = [row("inactive-project", { id: "inactive-project", active: false, assignedTeamIds: [], addedEmployeeIds: [], excludedEmployeeIds: [] })];
  assert.throws(
    () => buildUserProjectAssignmentStatements(db, { id: "employee-1", fullName: "Employee One" }, ["inactive-project"], rows, actor.id, now, ["audit-1"]),
    /INVALID_PROJECT_ASSIGNMENT/,
  );
  assert.throws(
    () => buildUserProjectAssignmentStatements(db, { id: "employee-1", fullName: "Employee One" }, ["unknown-project"], rows, actor.id, now, ["audit-1"]),
    /INVALID_PROJECT_ASSIGNMENT/,
  );
  assert.throws(
    () => buildUserProjectAssignmentStatements(db, { id: "employee-1", fullName: "Employee One" }, ["same", "same"], [], actor.id, now, ["audit-1"]),
    /DUPLICATE_PROJECT_ASSIGNMENT_ID/,
  );
});

test("does not write projects when assignments already match", () => {
  const { db, captured } = fakeDb();
  const rows = [row("project-1", {
    id: "project-1", active: true, assignedTeamIds: [],
    addedEmployeeIds: ["employee-1"], excludedEmployeeIds: [],
  })];
  const plan = buildUserProjectAssignmentStatements(
    db, { id: "employee-1", fullName: "Employee One" }, ["project-1"], rows, actor.id, now, [],
  );
  assert.equal(plan.statements.length, 0);
  assert.equal(captured.length, 0);
});

test("advances project updatedAt if the wall clock has not advanced", () => {
  const { db, captured } = fakeDb();
  const rows = [row("project-1", {
    id: "project-1", active: true, assignedTeamIds: [],
    addedEmployeeIds: [], excludedEmployeeIds: [],
  }, now)];
  const plan = buildUserProjectAssignmentStatements(
    db, { id: "employee-1", fullName: "Employee One" }, ["project-1"], rows, actor.id, now, ["audit-1"],
  );
  assert.equal(JSON.parse(String(captured[0].values[0])).updatedAt, new Date(Date.parse(now) + 1).toISOString());
  assert.equal(plan.changedProjectIds.length, 1);
});
