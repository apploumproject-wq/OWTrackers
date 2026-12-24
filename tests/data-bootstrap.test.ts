import assert from "node:assert/strict";
import test from "node:test";
import { filterBootstrapCollection, resolveAccessibleProjectIds, type BootstrapActor } from "../cloudflare/worker/data-bootstrap";
import { resolveDataScope } from "../cloudflare/worker/data-scope";

const accounts = [
  { id: "sup-a", role: "supervisor" as const, accountStatus: "actif", teamId: "team-a", supervisorId: "sup-a", matricule: "SUP-A" },
  { id: "emp-a", role: "employee" as const, accountStatus: "actif", teamId: "team-a", supervisorId: "sup-a", matricule: "EMP-A" },
  { id: "emp-b", role: "employee" as const, accountStatus: "actif", teamId: "team-b", supervisorId: "sup-b", matricule: "EMP-B" },
];

function actor(role: BootstrapActor["role"], id: string, permissions: string[] = [], planningAllowed = false): BootstrapActor {
  const account = accounts.find((item) => item.id === id);
  return {
    id,
    role,
    scope: resolveDataScope({
      id, role,
      teamId: account?.teamId,
      supervisorId: account?.supervisorId,
    }, accounts, [
      { id: "team-a", supervisorId: "sup-a" },
      { id: "team-b", supervisorId: "sup-b" },
    ]),
    permissions: new Set(permissions),
    planningAllowed,
    accessibleProjectIds: resolveAccessibleProjectIds({ id, role, teamId: account?.teamId }, [
      { id: "project-a", active: true, assignedTeamIds: ["team-a"], addedEmployeeIds: [], excludedEmployeeIds: [] },
      { id: "project-b", active: true, assignedTeamIds: ["team-b"], addedEmployeeIds: [], excludedEmployeeIds: [] },
    ], accounts, [
      { id: "team-a", supervisorId: "sup-a" },
      { id: "team-b", supervisorId: "sup-b" },
    ]),
    qualityProjectIds: resolveAccessibleProjectIds({ id, role, teamId: account?.teamId }, [
      { id: "project-a", active: true, assignedTeamIds: ["team-a"], addedEmployeeIds: [], excludedEmployeeIds: [] },
      { id: "project-a-archived", active: false, assignedTeamIds: ["team-a"], addedEmployeeIds: [], excludedEmployeeIds: [] },
      { id: "project-b", active: true, assignedTeamIds: ["team-b"], addedEmployeeIds: [], excludedEmployeeIds: [] },
    ], accounts, [
      { id: "team-a", supervisorId: "sup-a" },
      { id: "team-b", supervisorId: "sup-b" },
    ], true),
    accounts,
  };
}

test("employee bootstrap exposes only own activities and shift state", () => {
  const employee = actor("employee", "emp-a");
  assert.deepEqual(
    filterBootstrapCollection("activities", [
      { id: "a1", userId: "emp-a" }, { id: "b1", userId: "emp-b" },
    ], employee),
    [{ id: "a1", userId: "emp-a" }],
  );
  assert.deepEqual(
    filterBootstrapCollection("shift_states", [
      { userId: "emp-a" }, { userId: "emp-b" },
    ], employee),
    [{ userId: "emp-a" }],
  );
});

test("supervisor bootstrap stays inside supervised team and project scope", () => {
  const supervisor = actor("supervisor", "sup-a", ["manage:quality", "manage:leaves"]);
  assert.deepEqual(
    filterBootstrapCollection("leaves", [
      { id: "l1", employeeId: "emp-a" }, { id: "l2", employeeId: "emp-b" },
    ], supervisor),
    [{ id: "l1", employeeId: "emp-a" }],
  );
  assert.deepEqual(
    filterBootstrapCollection("quality_records", [
      { id: "q1", projectId: "project-a" }, { id: "q2", projectId: "project-b" }, { id: "q3", projectId: "project-a-archived" },
    ], supervisor),
    [{ id: "q1", projectId: "project-a" }],
  );
});

test("employees retain access to their own leave and correction requests only", () => {
  const employee = actor("employee", "emp-a");
  assert.deepEqual(
    filterBootstrapCollection("leaves", [
      { id: "l1", employeeId: "emp-a" }, { id: "l2", employeeId: "emp-b" },
    ], employee),
    [{ id: "l1", employeeId: "emp-a" }],
  );
  assert.deepEqual(
    filterBootstrapCollection("correction_requests", [
      { id: "c1", employeeId: "emp-a" }, { id: "c2", employeeId: "emp-b" },
    ], employee),
    [{ id: "c1", employeeId: "emp-a" }],
  );
});

test("employees receive only assigned active projects", () => {
  const employee = actor("employee", "emp-a");
  assert.deepEqual(
    filterBootstrapCollection("projects", [
      { id: "p1", active: true, assignedTeamIds: ["team-a"], addedEmployeeIds: [], excludedEmployeeIds: [] },
      { id: "p2", active: true, assignedTeamIds: ["team-b"], addedEmployeeIds: [], excludedEmployeeIds: [] },
      { id: "p3", active: false, assignedTeamIds: ["team-a"], addedEmployeeIds: [], excludedEmployeeIds: [] },
    ], employee).map((row) => (row as { id: string }).id),
    ["p1"],
  );
});

test("planning data is hidden unless planning access is enabled", () => {
  const employee = actor("employee", "emp-a", [], false);
  assert.deepEqual(filterBootstrapCollection("schedules", [{ userId: "emp-a" }], employee), []);
  assert.deepEqual(filterBootstrapCollection("planning_manual_rows", [{ matricule: "EMP-A" }], employee), []);
  assert.deepEqual(filterBootstrapCollection("planning_day_counts", [{ "2026-12-24": 12 }], employee), []);
});

test("planning day counts are visible only with explicit planning access", () => {
  const employee = actor("employee", "emp-a", [], true);
  assert.deepEqual(
    filterBootstrapCollection("planning_day_counts", [{ "2026-12-24": 12 }], employee),
    [{ "2026-12-24": 12 }],
  );
});

test("shared reference data is readable but administrative and unknown collections fail closed", () => {
  const employee = actor("employee", "emp-a");
  assert.equal(filterBootstrapCollection("companies", [{ id: "c1" }], employee).length, 1);
  assert.equal(filterBootstrapCollection("admin_config", [{ lunchBreakMinutes: 45 }], employee).length, 1);
  assert.deepEqual(filterBootstrapCollection("audit_logs", [{ id: "secret" }], employee), []);
  assert.deepEqual(filterBootstrapCollection("unregistered_collection", [{ id: "secret" }], employee), []);
});

test("manager retains the current company-wide project and quality perimeter", () => {
  const manager = actor("manager", "manager-a");
  assert.equal(filterBootstrapCollection("projects", [{ id: "p1" }], manager).length, 1);
  assert.equal(filterBootstrapCollection("quality_records", [{ id: "q1" }], manager).length, 1);
});


test("supervisor project scope ignores a stale profile team and mismatched employee links", () => {
  const mismatchedAccounts = [
    { id: "sup-a", role: "supervisor" as const, accountStatus: "actif", teamId: "team-b", supervisorId: "sup-a" },
    { id: "emp-a", role: "employee" as const, accountStatus: "actif", teamId: "team-a", supervisorId: "sup-a" },
    { id: "emp-cross-team", role: "employee" as const, accountStatus: "actif", teamId: "team-b", supervisorId: "sup-a" },
  ];
  const projectIds = resolveAccessibleProjectIds(
    { id: "sup-a", role: "supervisor", teamId: "team-b" },
    [
      { id: "project-a", active: true, assignedTeamIds: ["team-a"], addedEmployeeIds: [], excludedEmployeeIds: [] },
      { id: "project-b", active: true, assignedTeamIds: ["team-b"], addedEmployeeIds: [], excludedEmployeeIds: [] },
      { id: "project-c", active: true, assignedTeamIds: [], addedEmployeeIds: ["emp-cross-team"], excludedEmployeeIds: [] },
    ],
    mismatchedAccounts,
    [
      { id: "team-a", supervisorId: "sup-a" },
      { id: "team-b", supervisorId: "sup-b" },
    ],
  );
  assert.deepEqual([...projectIds], ["project-a"]);
});
