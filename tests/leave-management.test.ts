import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCreatedLeaveRecord,
  buildUpdatedLeaveRecord,
  canManageLeaveTarget,
  hasApprovedLeaveConflict,
  normalizeLeavePeriod,
} from "../cloudflare/worker/leave-management";

const admin = { id: "admin-1", role: "admin" as const, matricule: null, fullName: "Admin", profile: {} };
const manager = { id: "manager-1", role: "manager" as const, matricule: "M-1", fullName: "Manager", profile: { teamId: "team-1" } };
const supervisor = { id: "supervisor-1", role: "supervisor" as const, matricule: "S-1", fullName: "Supervisor", profile: { teamId: "team-1" } };
const employee = { id: "employee-1", role: "employee" as const, matricule: "E-1", fullName: "Employee", profile: { teamId: "team-1" } };

test("matches admin, manager and supervisor leave scopes", () => {
  assert.equal(canManageLeaveTarget(admin, employee, [admin, manager, supervisor, employee], [], true), true);
  assert.equal(canManageLeaveTarget(manager, employee, [admin, manager, supervisor, employee], [], true), true);
  assert.equal(canManageLeaveTarget(supervisor, employee, [admin, manager, supervisor, employee], [], true), true);
  assert.equal(canManageLeaveTarget(supervisor, { ...employee, profile: { teamId: "team-2" } }, [admin, manager, supervisor, employee], [], true), false);
  assert.equal(canManageLeaveTarget(supervisor, employee, [admin, manager, supervisor, employee], [], false), false);
});

test("validates leave dates and hours", () => {
  assert.throws(() => normalizeLeavePeriod({ startDate: "2026-02-30", endDate: "2026-03-01", startTime: "09:00", endTime: "10:00" }), /INVALID_LEAVE_DATE/);
  assert.throws(() => normalizeLeavePeriod({ startDate: "2026-12-25", endDate: "2026-12-24", startTime: "09:00", endTime: "10:00" }), /LEAVE_END_BEFORE_START/);
  assert.throws(() => normalizeLeavePeriod({ startDate: "2026-12-25", endDate: "2026-12-25", startTime: "12:00", endTime: "11:00" }), /LEAVE_END_TIME_BEFORE_START/);
  assert.equal(normalizeLeavePeriod({ startDate: "2026-12-25", endDate: "2026-12-25", startTime: "09:00", endTime: "10:00" }).status, "en_attente");
});

test("detects overlapping approved leaves for the same employee only", () => {
  const existing = [{
    id: "leave-1", employeeId: "employee-1", startDate: "2026-12-25", endDate: "2026-12-26",
    startTime: "09:00", endTime: "12:00", status: "valide" as const, history: [],
  }];
  const overlap = normalizeLeavePeriod({ startDate: "2026-12-25", endDate: "2026-12-25", startTime: "10:00", endTime: "11:00", status: "valide" });
  assert.equal(hasApprovedLeaveConflict(existing, "employee-1", overlap), true);
  assert.equal(hasApprovedLeaveConflict(existing, "employee-2", overlap), false);
  assert.equal(hasApprovedLeaveConflict(existing, "employee-1", overlap, "leave-1"), false);
});

test("creates and updates leave records with an immutable action history", () => {
  const period = normalizeLeavePeriod({ startDate: "2026-12-25", endDate: "2026-12-25", startTime: "09:00", endTime: "12:00", status: "en_attente", motif: "  Rendez-vous  " });
  const created = buildCreatedLeaveRecord(manager, employee, period, "2026-12-24T12:00:00.000Z", "leave-1", "trace-1");
  assert.equal(created.employeeId, employee.id);
  assert.equal(created.motif, "Rendez-vous");
  const updatedPeriod = normalizeLeavePeriod({ ...period, status: "valide" });
  const updated = buildUpdatedLeaveRecord(created, admin, updatedPeriod, "2026-12-24T13:00:00.000Z", "trace-2");
  assert.equal(updated.status, "valide");
  assert.equal(updated.validatedAt, "2026-12-24T13:00:00.000Z");
  assert.equal(updated.history.length, 2);
  assert.equal(updated.history[0].action, "statut");
});
