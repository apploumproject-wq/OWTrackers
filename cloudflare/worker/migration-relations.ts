export type MigrationRelationIssue = {
  code: string;
  path: string;
  value?: string;
};

export type MigrationRelationReport = {
  valid: boolean;
  checkedReferenceCount: number;
  issues: MigrationRelationIssue[];
};

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const rows = (entries: Record<string, unknown>, key: string): Obj[] =>
  Array.isArray(entries[key]) ? (entries[key] as unknown[]).filter(isObj) : [];
const ids = (values: Obj[]): Set<string> =>
  new Set(values.map((row) => row.id).filter((id): id is string => typeof id === "string" && !!id));

/**
 * Checks cross-collection references without modifying or returning source data.
 * Only fields defined as identifiers in the OWTrackers domain model are checked.
 */
export function validateMigrationRelations(entries: Record<string, unknown>): MigrationRelationReport {
  const issues: MigrationRelationIssue[] = [];
  let checkedReferenceCount = 0;
  const accounts = rows(entries, "owtrackers_accounts_v2");
  const teams = rows(entries, "owtrackers_teams_v2");
  const companies = rows(entries, "owtrackers_companies_v1");
  const tasks = rows(entries, "owtrackers_tasks_v1");
  const projects = rows(entries, "owtrackers_projects_v1");
  const templates = rows(entries, "owtrackers_form_templates_v1");
  const qualityCriteria = rows(entries, "owtrackers_qc_criteria_v1");
  const outings = rows(entries, "owtrackers_outing_requests_v2");
  const accountIds = ids(accounts);
  const teamIds = ids(teams);
  const companyIds = ids(companies);
  const taskIds = ids(tasks);
  const projectIds = ids(projects);
  const templateIds = ids(templates);
  const qualityCriterionIds = ids(qualityCriteria);
  const outingIds = ids(outings);
  const activityIds = new Set<string>();
  const formVersionIds = new Set<string>();
  for (const project of projects) {
    if (Array.isArray(project.formVersions)) {
      for (const version of project.formVersions) {
        if (isObj(version) && typeof version.id === "string") formVersionIds.add(version.id);
      }
    }
  }
  for (const [key, value] of Object.entries(entries)) {
    if (key.startsWith("owtrackers_activities_v3_") && Array.isArray(value)) {
      for (const activity of value) if (isObj(activity) && typeof activity.id === "string") activityIds.add(activity.id);
    }
  }

  const check = (value: unknown, allowed: Set<string>, path: string, optional = false) => {
    if (optional && value === "all") return;
    if (value === undefined || value === null || value === "") {
      if (!optional) issues.push({ code: "MISSING_RELATION", path });
      return;
    }
    checkedReferenceCount += 1;
    if (typeof value !== "string" || !allowed.has(value)) {
      issues.push({ code: "UNKNOWN_RELATION", path, value: typeof value === "string" ? value : String(value) });
    }
  };
  const checkList = (value: unknown, allowed: Set<string>, path: string) => {
    if (value === undefined) {
      issues.push({ code: "MISSING_RELATION_LIST", path });
      return;
    }
    if (!Array.isArray(value)) {
      issues.push({ code: "INVALID_RELATION_LIST", path });
      return;
    }
    value.forEach((item, index) => check(item, allowed, `${path}[${index}]`));
  };
  const checkRecordList = (value: unknown, path: string): Obj[] => {
    if (value === undefined) {
      issues.push({ code: "MISSING_RELATION_LIST", path });
      return [];
    }
    if (!Array.isArray(value)) {
      issues.push({ code: "INVALID_RELATION_LIST", path });
      return [];
    }
    return value.map((item, index) => {
      if (isObj(item)) return item;
      issues.push({ code: "INVALID_RELATION_RECORD", path: `${path}[${index}]` });
      return null;
    }).filter((item): item is Obj => item !== null);
  };

  accounts.forEach((row, i) => {
    check(row.teamId, teamIds, `owtrackers_accounts_v2[${i}].teamId`, true);
    check(row.supervisorId, accountIds, `owtrackers_accounts_v2[${i}].supervisorId`, true);
  });
  teams.forEach((row, i) => {
    check(row.supervisorId, accountIds, `owtrackers_teams_v2[${i}].supervisorId`, true);
    check(row.defaultCompanyId, companyIds, `owtrackers_teams_v2[${i}].defaultCompanyId`, true);
  });
  rows(entries, "owtrackers_schedules_v2").forEach((row, i) => {
    check(row.userId, accountIds, `owtrackers_schedules_v2[${i}].userId`);
    check(row.teamId, teamIds, `owtrackers_schedules_v2[${i}].teamId`);
  });
  outings.forEach((row, i) => {
    check(row.userId, accountIds, `owtrackers_outing_requests_v2[${i}].userId`);
    check(row.teamId, teamIds, `owtrackers_outing_requests_v2[${i}].teamId`);
    check(row.reviewedBy, accountIds, `owtrackers_outing_requests_v2[${i}].reviewedBy`, true);
  });
  rows(entries, "owtrackers_ref_times_v1").forEach((row, i) => {
    check(row.companyId, companyIds, `owtrackers_ref_times_v1[${i}].companyId`);
    check(row.taskId, taskIds, `owtrackers_ref_times_v1[${i}].taskId`);
  });
  rows(entries, "owtrackers_objectives_v2").forEach((row, i) => {
    const scopeIds = row.scopeType === "employee" ? accountIds : row.scopeType === "team" ? teamIds : new Set<string>();
    check(row.scopeId, scopeIds, `owtrackers_objectives_v2[${i}].scopeId`);
    check(row.companyId, companyIds, `owtrackers_objectives_v2[${i}].companyId`, row.companyId === "all");
    check(row.taskId, taskIds, `owtrackers_objectives_v2[${i}].taskId`, row.taskId === "all");
  });
  rows(entries, "owtrackers_qc_records_v2").forEach((row, i) => {
    check(row.employeeId, accountIds, `owtrackers_qc_records_v2[${i}].employeeId`);
    check(row.teamId, teamIds, `owtrackers_qc_records_v2[${i}].teamId`);
    check(row.companyId, companyIds, `owtrackers_qc_records_v2[${i}].companyId`);
    check(row.taskId, taskIds, `owtrackers_qc_records_v2[${i}].taskId`);
    check(row.activityId, activityIds, `owtrackers_qc_records_v2[${i}].activityId`);
    check(row.projectId, projectIds, `owtrackers_qc_records_v2[${i}].projectId`, true);
    check(row.formVersionId, formVersionIds, `owtrackers_qc_records_v2[${i}].formVersionId`, true);
    checkRecordList(row.criteriaResults, `owtrackers_qc_records_v2[${i}].criteriaResults`)
      .forEach((result, j) => check(result.criterionId, qualityCriterionIds, `owtrackers_qc_records_v2[${i}].criteriaResults[${j}].criterionId`));
  });
  rows(entries, "owtrackers_correction_requests_v2").forEach((row, i) => {
    check(row.employeeId, accountIds, `owtrackers_correction_requests_v2[${i}].employeeId`);
    check(row.teamId, teamIds, `owtrackers_correction_requests_v2[${i}].teamId`);
    check(row.activityId, activityIds, `owtrackers_correction_requests_v2[${i}].activityId`);
    check(row.reviewedBy, accountIds, `owtrackers_correction_requests_v2[${i}].reviewedBy`, true);
  });
  rows(entries, "owtrackers_leaves_v1").forEach((row, i) => {
    check(row.employeeId, accountIds, `owtrackers_leaves_v1[${i}].employeeId`);
    check(row.createdById, accountIds, `owtrackers_leaves_v1[${i}].createdById`);
    check(row.updatedById, accountIds, `owtrackers_leaves_v1[${i}].updatedById`, true);
    checkRecordList(row.history, `owtrackers_leaves_v1[${i}].history`)
      .forEach((trace, j) => check(trace.actorId, accountIds, `owtrackers_leaves_v1[${i}].history[${j}].actorId`));
  });
  projects.forEach((row, i) => {
    checkList(row.assignedTeamIds, teamIds, `owtrackers_projects_v1[${i}].assignedTeamIds`);
    checkList(row.addedEmployeeIds, accountIds, `owtrackers_projects_v1[${i}].addedEmployeeIds`);
    checkList(row.excludedEmployeeIds, accountIds, `owtrackers_projects_v1[${i}].excludedEmployeeIds`);
    check(row.currentFormVersionId, new Set(Array.isArray(row.formVersions) ? row.formVersions.filter(isObj).map((v) => v.id).filter((v): v is string => typeof v === "string") : []), `owtrackers_projects_v1[${i}].currentFormVersionId`);
    if (!Array.isArray(row.formVersions)) {
      issues.push({ code: "INVALID_FORM_VERSIONS", path: `owtrackers_projects_v1[${i}].formVersions` });
    } else row.formVersions.forEach((version, j) => {
      if (!isObj(version)) {
        issues.push({ code: "INVALID_RELATION_RECORD", path: `owtrackers_projects_v1[${i}].formVersions[${j}]` });
        return;
      }
      check(version.publishedById, accountIds, `owtrackers_projects_v1[${i}].formVersions[${j}].publishedById`);
      if (version.projectId !== row.id) issues.push({ code: "FORM_VERSION_PROJECT_MISMATCH", path: `owtrackers_projects_v1[${i}].formVersions[${j}].projectId`, value: typeof version.projectId === "string" ? version.projectId : String(version.projectId) });
      check(version.sourceTemplateId, templateIds, `owtrackers_projects_v1[${i}].formVersions[${j}].sourceTemplateId`, true);
    });
  });
  for (const [key, value] of Object.entries(entries)) {
    if (!key.startsWith("owtrackers_activities_v3_") || !Array.isArray(value)) continue;
    value.forEach((activity, i) => {
      if (!isObj(activity)) return;
      check(activity.userId, accountIds, `${key}[${i}].userId`);
      check(activity.projectId, projectIds, `${key}[${i}].projectId`, true);
      check(activity.taskId, taskIds, `${key}[${i}].taskId`, true);
      check(activity.companyId, companyIds, `${key}[${i}].companyId`, true);
      check(activity.formVersionId, formVersionIds, `${key}[${i}].formVersionId`, true);
      check(activity.authorizationRequestId, outingIds, `${key}[${i}].authorizationRequestId`, true);
    });
  }
  for (const [key, value] of Object.entries(entries)) {
    if (!key.startsWith("owtrackers_shift_v2_") || !isObj(value) || !isObj(value.activeTimer)) continue;
    check(value.activeTimer.authorizationRequestId, outingIds, `${key}.activeTimer.authorizationRequestId`, true);
    check(value.activeTimer.projectId, projectIds, `${key}.activeTimer.projectId`, true);
    check(value.activeTimer.taskId, taskIds, `${key}.activeTimer.taskId`, true);
    check(value.activeTimer.companyId, companyIds, `${key}.activeTimer.companyId`, true);
    check(value.activeTimer.formVersionId, formVersionIds, `${key}.activeTimer.formVersionId`, true);
  }
  const planningAccess = entries.owtrackers_planning_access_users_v1;
  if (planningAccess !== undefined) checkList(planningAccess, accountIds, "owtrackers_planning_access_users_v1");
  const taskMap = entries.owtrackers_company_task_map_v1;
  if (isObj(taskMap)) {
    for (const [companyId, taskList] of Object.entries(taskMap)) {
      check(companyId, companyIds, `owtrackers_company_task_map_v1.${companyId}`);
      checkList(taskList, taskIds, `owtrackers_company_task_map_v1.${companyId}`);
    }
  }
  return { valid: issues.length === 0, checkedReferenceCount, issues };
}
