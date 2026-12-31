import assert from "node:assert/strict";
import test from "node:test";
import type { ActivityRecord, ManagedEmployee, ProjectRecord } from "../src/core/types";
import { createEmployeeManagementService } from "../src/services/employeeManagementService";

test("employee management service delegates matricule, assignment and activity reads", () => {
  const employee = { id: "employee-1", teamId: "team-1" } as ManagedEmployee;
  const project = { id: "project-1" } as ProjectRecord;
  const activity = { id: "activity-1", userId: "employee-1" } as ActivityRecord;
  const calls: string[] = [];
  const service = createEmployeeManagementService({
    generateNextMatricule() {
      calls.push("generateNextMatricule");
      return "OW-0014";
    },
    isEmployeeAssignedToProject(receivedEmployee, receivedProject) {
      calls.push("isEmployeeAssignedToProject");
      assert.equal(receivedEmployee, employee);
      assert.equal(receivedProject, project);
      return true;
    },
    getActivitiesForUser(userId) {
      calls.push("getActivitiesForUser");
      assert.equal(userId, "employee-1");
      return [activity];
    },
  } as never);

  assert.equal(service.generateMatriculeCandidate(), "OW-0014");
  assert.equal(service.isAssignedToProject(employee, project), true);
  assert.deepEqual(service.getActivities("employee-1"), [activity]);
  assert.deepEqual(calls, [
    "generateNextMatricule",
    "isEmployeeAssignedToProject",
    "getActivitiesForUser",
  ]);
});
