import assert from "node:assert/strict";
import test from "node:test";
import { buildExcelUserImportPlan } from "../cloudflare/worker/user-import";
import type { UserProjectAssignmentRow } from "../cloudflare/worker/user-project-assignments";

const projectRows: UserProjectAssignmentRow[] = [
  {
    record_id: "project-1",
    owner_user_id: null,
    updated_at: "2026-12-24T12:00:00.000Z",
    payload: JSON.stringify({ id: "project-1", name: "Project One", code: "PRJ-001", active: true }),
  },
  {
    record_id: "project-off",
    owner_user_id: null,
    updated_at: "2026-12-24T12:00:00.000Z",
    payload: JSON.stringify({ id: "project-off", name: "Disabled", code: "PRJ-OFF", active: false }),
  },
];

test("plans valid employee and supervisor rows with default schedules and provisional passwords", () => {
  const plan = buildExcelUserImportPlan([
    { rowNumber: 2, fullName: " Employee   One ", matricule: "EMP-001", rawRole: "Employé", rawProjects: "PRJ-001" },
    { rowNumber: 3, fullName: "Supervisor Two", matricule: "SUP-002", role: "supervisor", projectIds: ["project-1"] },
  ], [], projectRows, "admin", "2026-12-24");
  assert.equal(plan.users.length, 2);
  assert.equal(plan.users[0].fullName, "Employee One");
  assert.equal(plan.users[0].provisionalPassword, "2026-OWT-EMP-001");
  assert.equal(plan.users[0].schedule?.plannedStart, "08:30");
  assert.equal(plan.users[1].role, "supervisor");
  assert.equal(plan.createdAccounts.length, 2);
  assert.equal(plan.rejectedItems.length, 0);
});

test("rejects duplicate matricules, administrators, invalid projects and manager imports by managers", () => {
  const plan = buildExcelUserImportPlan([
    { rowNumber: 2, fullName: "Employee One", matricule: "EMP-001", role: "employee", projectIds: ["project-1"] },
    { rowNumber: 3, fullName: "Duplicate", matricule: "EMP-001", role: "employee", projectIds: ["project-1"] },
    { rowNumber: 4, fullName: "Admin", matricule: "ADM-001", role: "admin", projectIds: ["project-1"] },
    { rowNumber: 5, fullName: "Unknown Project", matricule: "EMP-005", role: "employee", projectIds: ["missing"] },
    { rowNumber: 6, fullName: "Manager", matricule: "MAN-006", role: "manager", projectIds: ["project-1"] },
  ], [{ matricule: "EXIST-001", username: null }], projectRows, "manager", "2026-12-24");
  assert.equal(plan.users.length, 1);
  assert.equal(plan.rejectedItems.length, 4);
  assert.ok(plan.rejectedItems.some((item) => item.reason.includes("déjà existant")));
  assert.ok(plan.rejectedItems.some((item) => item.reason.includes("Administrateur")));
  assert.ok(plan.rejectedItems.some((item) => item.reason.includes("introuvable")));
  assert.ok(plan.rejectedItems.some((item) => item.reason.includes("seul un administrateur")));
});

test("rejects missing project assignments and more than twenty projects", () => {
  const manyProjects = Array.from({ length: 21 }, (_, index) => ({
    record_id: "project-" + index,
    owner_user_id: null,
    updated_at: "2026-12-24T12:00:00.000Z",
    payload: JSON.stringify({ id: "project-" + index, name: "Project " + index, code: "PRJ-" + index, active: true }),
  }));
  const missing = buildExcelUserImportPlan([
    { fullName: "No Project", matricule: "EMP-001", role: "employee" },
  ], [], projectRows, "admin", "2026-12-24");
  assert.equal(missing.users.length, 0);
  assert.match(missing.rejectedItems[0].reason, /Projet manquant/);

  const tooMany = buildExcelUserImportPlan([
    { fullName: "Many Projects", matricule: "EMP-002", role: "employee", projectIds: manyProjects.map((p) => p.record_id) },
  ], [], manyProjects, "admin", "2026-12-24");
  assert.equal(tooMany.users.length, 0);
  assert.match(tooMany.rejectedItems[0].reason, /Maximum 20 projets/);
});
