import test from "node:test";
import assert from "node:assert/strict";
import { validateMigrationRelations } from "../cloudflare/worker/migration-relations";

const validEntries = () => ({
  owtrackers_accounts_v2: [
    { id: "admin", teamId: "", supervisorId: "" },
    { id: "employee", teamId: "team-1", supervisorId: "admin" },
  ],
  owtrackers_teams_v2: [{ id: "team-1", supervisorId: "admin", defaultCompanyId: "company-1" }],
  owtrackers_companies_v1: [{ id: "company-1" }],
  owtrackers_tasks_v1: [{ id: "task-1" }],
  owtrackers_form_templates_v1: [{ id: "template-1" }],
  owtrackers_qc_criteria_v1: [{ id: "criterion-1" }],
  owtrackers_schedules_v2: [{ id: "schedule-1", userId: "employee", teamId: "team-1" }],
  owtrackers_outing_requests_v2: [{ id: "outing-1", userId: "employee", teamId: "team-1", reviewedBy: "Administrateur principal" }],
  owtrackers_ref_times_v1: [{ id: "ref-1", companyId: "company-1", taskId: "task-1" }],
  owtrackers_objectives_v2: [
    { id: "objective-employee", scopeType: "employee", scopeId: "employee", companyId: "all", taskId: "all" },
    { id: "objective-team", scopeType: "team", scopeId: "team-1", companyId: "company-1", taskId: "task-1" },
  ],
  owtrackers_projects_v1: [{
    id: "project-1",
    assignedTeamIds: ["team-1"],
    addedEmployeeIds: ["employee"],
    excludedEmployeeIds: [],
    currentFormVersionId: "version-1",
    formVersions: [{ id: "version-1", projectId: "project-1", publishedById: "admin", sourceTemplateId: "template-1" }],
  }],
  owtrackers_activities_v3_employee: [{
    id: "activity-1", userId: "employee", projectId: "project-1", taskId: "task-1",
    companyId: "company-1", authorizationRequestId: "outing-1",
  }],
  owtrackers_qc_records_v2: [{
    id: "qc-1", employeeId: "employee", teamId: "team-1", companyId: "company-1",
    taskId: "task-1", activityId: "activity-1", projectId: "project-1", formVersionId: "version-1",
    criteriaResults: [{ criterionId: "criterion-1", label: "C1", rating: "conforme" }],
  }],
  owtrackers_correction_requests_v2: [{
    id: "correction-1", employeeId: "employee", teamId: "team-1", activityId: "activity-1", reviewedBy: "admin",
  }],
  owtrackers_leaves_v1: [{
    id: "leave-1", employeeId: "employee", createdById: "admin", updatedById: "admin",
    history: [{ actorId: "admin" }],
  }],
  owtrackers_shift_v2_employee: { userId: "employee", activeTimer: { authorizationRequestId: "outing-1" } },
  owtrackers_company_task_map_v1: { "company-1": ["task-1"] },
  owtrackers_planning_access_users_v1: ["employee"],
});

test("validates known user, team, project, activity, form and business relations", () => {
  const report = validateMigrationRelations(validEntries());
  assert.equal(report.valid, true, JSON.stringify(report.issues));
  assert.ok(report.checkedReferenceCount >= 25);
});

test("blocks unknown employee, team, activity and project references", () => {
  const entries = validEntries();
  (entries.owtrackers_schedules_v2[0] as any).userId = "missing-user";
  (entries.owtrackers_projects_v1[0] as any).assignedTeamIds = ["missing-team"];
  (entries.owtrackers_qc_records_v2[0] as any).activityId = "missing-activity";
  (entries.owtrackers_activities_v3_employee[0] as any).projectId = "missing-project";
  const report = validateMigrationRelations(entries);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.path.includes("schedules_v2") && issue.code === "UNKNOWN_RELATION"));
  assert.ok(report.issues.some((issue) => issue.path.includes("assignedTeamIds") && issue.code === "UNKNOWN_RELATION"));
  assert.ok(report.issues.some((issue) => issue.path.includes("qc_records_v2") && issue.code === "UNKNOWN_RELATION"));
  assert.ok(report.issues.some((issue) => issue.path.includes("activities_v3") && issue.code === "UNKNOWN_RELATION"));
});

test("does not reject intentionally blank optional relations", () => {
  const entries = validEntries();
  (entries.owtrackers_accounts_v2[0] as any).teamId = "";
  (entries.owtrackers_teams_v2[0] as any).defaultCompanyId = "";
  (entries.owtrackers_outing_requests_v2[0] as any).reviewedBy = "";
  const report = validateMigrationRelations(entries);
  assert.equal(report.valid, true, JSON.stringify(report.issues));
});


test("accepts all-company/task objective sentinels but rejects all as an employee or team ID", () => {
  const entries = validEntries();
  (entries.owtrackers_objectives_v2[0] as any).companyId = "all";
  (entries.owtrackers_objectives_v2[0] as any).taskId = "all";
  (entries.owtrackers_objectives_v2[0] as any).scopeId = "all";
  const report = validateMigrationRelations(entries);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.path.includes("scopeId") && issue.code === "UNKNOWN_RELATION"));
});

test("requires the team relation on an outing request", () => {
  const entries = validEntries();
  (entries.owtrackers_outing_requests_v2[0] as any).teamId = "";
  const report = validateMigrationRelations(entries);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.path.includes("outing_requests_v2") && issue.path.endsWith(".teamId")));
});


test("blocks quality results that refer to missing quality criteria and planning users", () => {
  const entries = validEntries();
  (entries.owtrackers_qc_records_v2[0] as any).criteriaResults = [{ criterionId: "missing-criterion" }];
  (entries.owtrackers_planning_access_users_v1 as any[])[0] = "missing-user";
  const report = validateMigrationRelations(entries);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.path.includes("criteriaResults") && issue.code === "UNKNOWN_RELATION"));
  assert.ok(report.issues.some((issue) => issue.path.includes("planning_access") && issue.code === "UNKNOWN_RELATION"));
});



test("rejects projects with missing required relation lists", () => {
  const entries = validEntries();
  delete (entries.owtrackers_projects_v1[0] as any).addedEmployeeIds;
  const report = validateMigrationRelations(entries);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.code === "MISSING_RELATION_LIST" && issue.path.endsWith(".addedEmployeeIds")));
});


test("requires quality criteria results and leave history arrays", () => {
  const entries = validEntries();
  delete (entries.owtrackers_qc_records_v2[0] as any).criteriaResults;
  (entries.owtrackers_leaves_v1[0] as any).history = "not-an-array";
  const report = validateMigrationRelations(entries);
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.code === "MISSING_RELATION_LIST" && issue.path.endsWith(".criteriaResults")));
  assert.ok(report.issues.some((issue) => issue.code === "INVALID_RELATION_LIST" && issue.path.endsWith(".history")));
});


test("preserves reviewer display names instead of treating them as user IDs", () => {
  const entries = validEntries();
  (entries.owtrackers_outing_requests_v2[0] as any).reviewedBy = "Sophie Martin";
  (entries.owtrackers_correction_requests_v2[0] as any).reviewedBy = "Jean Dupont";
  const report = validateMigrationRelations(entries);
  assert.equal(report.valid, true, JSON.stringify(report.issues));
});
