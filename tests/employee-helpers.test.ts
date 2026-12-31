import assert from "node:assert/strict";
import test from "node:test";
import { generateNextMatriculeCandidate, isEmployeeAssignedToProject } from "../src/domain/employeeHelpers";

test("generates the next OW matricule from the highest valid existing value", () => {
  assert.equal(generateNextMatriculeCandidate([
    { matricule: "OW-0002" },
    { matricule: "ow-0012" },
    { matricule: "EMP-9999" },
    { matricule: "OW-invalid" },
    { matricule: "OW-0008-extra" },
    { matricule: null },
  ]), "OW-0013");
});

test("starts matricule sequence at OW-0001 when no valid OW value exists", () => {
  assert.equal(generateNextMatriculeCandidate([{ matricule: "EMP-100" }, {}]), "OW-0001");
});

test("recognizes direct employee assignments even when team is excluded", () => {
  assert.equal(isEmployeeAssignedToProject(
    { id: "employee-1", teamId: "team-1" },
    { addedEmployeeIds: ["employee-1"], assignedTeamIds: ["team-1"], excludedEmployeeIds: ["employee-1"] },
  ), true);
});

test("honors team assignment exclusions and missing team IDs", () => {
  const project = { addedEmployeeIds: [], assignedTeamIds: ["team-1"], excludedEmployeeIds: ["employee-2"] };
  assert.equal(isEmployeeAssignedToProject({ id: "employee-1", teamId: "team-1" }, project), true);
  assert.equal(isEmployeeAssignedToProject({ id: "employee-2", teamId: "team-1" }, project), false);
  assert.equal(isEmployeeAssignedToProject({ id: "employee-3" }, project), false);
});
