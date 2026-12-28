import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { buildMigrationImportManifest } from "../cloudflare/worker/migration-import-manifest";
import { buildMigrationImportPlan } from "../cloudflare/worker/migration-import-plan";

const origin = process.env.OWTRACKERS_TEST_ORIGIN ?? "http://127.0.0.1:8787";
const setupSecret = "local-ci-only-setup-secret";
const passwordHash = "a".repeat(32) + "$" + "b".repeat(64);
const emptyStaticEntries = {
  owtrackers_admin_config_v1: { lunchBreakMinutes: 60 },
  owtrackers_schedules_v2: [],
  owtrackers_outing_requests_v2: [],
  owtrackers_companies_v1: [],
  owtrackers_tasks_v1: [],
  owtrackers_company_task_map_v1: {},
  owtrackers_accounts_v2: [],
  owtrackers_teams_v2: [],
  owtrackers_supervisor_perms_v1: [],
  owtrackers_ref_times_v1: [],
  owtrackers_objectives_v2: [],
  owtrackers_qc_criteria_v1: [],
  owtrackers_qc_records_v2: [],
  owtrackers_correction_requests_v2: [],
  owtrackers_audit_logs_v2: [],
  owtrackers_projects_v1: [],
  owtrackers_form_templates_v1: [],
  owtrackers_leaves_v1: [],
  owtrackers_planning_manual_rows_v1: [],
  owtrackers_planning_day_counts_v1: {},
  owtrackers_planning_access_users_v1: [],
};

async function api(
  path: string,
  method: "GET" | "POST" = "GET",
  body?: unknown,
  cookie?: string,
  extraHeaders: Record<string, string> = {},
) {
  const headers = new Headers({ origin, ...extraHeaders });
  if (cookie) headers.set("cookie", cookie);
  if (body !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(origin + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw }; }
  return { response, data };
}

async function main() {
  const ready = await api("/api/ready");
  assert.equal(ready.response.status, 200, "local D1 Worker must be ready");

  const setup = await api("/api/auth/setup", "POST", {
    username: "cloudadmin",
    fullName: "Cloudflare Admin",
    email: "admin@example.test",
    password: "Test-Only-Admin-Password-2026!",
  }, undefined, { "x-owtrackers-setup-key": setupSecret });
  assert.equal(setup.response.status, 201, JSON.stringify(setup.data));
  const cookieHeader = setup.response.headers.get("set-cookie");
  assert.ok(cookieHeader, "initial setup must issue an HttpOnly session cookie");
  const cookie = cookieHeader.split(";")[0];
  const adminId = setup.data.user.id as string;
  assert.ok(adminId);

  const me = await api("/api/auth/me", "GET", undefined, cookie);
  assert.equal(me.response.status, 200);
  assert.equal(me.data.user.id, adminId);
  assert.equal(me.data.user.isPrimaryAdmin, true);

  const backup = {
    format: "owtrackers-local-backup",
    version: 1,
    app: "OWTrackers",
    createdAt: "2026-12-24T10:00:00.000Z",
    sourceOrigin: "https://legacy-owtrackers.example",
    entries: {
      ...emptyStaticEntries,
      owtrackers_accounts_v2: [
        {
          id: "local-admin", username: "oldadmin", email: "admin@example.test",
          fullName: "Legacy Admin", role: "admin", isPrimaryAdmin: true,
          passwordHash,
        },
        {
          id: "local-agent", username: "agent.one", email: "agent@example.test",
          fullName: "Agent One", role: "employee", isPrimaryAdmin: false,
          passwordHash: "c".repeat(32) + "$" + "d".repeat(64),
        },
      ],
      owtrackers_companies_v1: [{ id: "company-1", name: "Company One" }],
      owtrackers_teams_v2: [{
        id: "team-1", name: "Team 1", site: "Site", supervisorId: "local-admin",
        supervisorName: "Legacy Admin", defaultCompanyId: "company-1",
        productivityRate: 90, qualityScore: 95,
      }],
      owtrackers_schedules_v2: [{
        userId: "local-agent", employeeName: "Agent One", matricule: "AG-001",
        teamId: "team-1", teamName: "Team 1", plannedStart: "08:30",
        plannedEnd: "17:30", restDays: [], isCustom: false,
      }],
    },
    summary: { keyCount: 21, recordCount: 6, jsonBytes: 2000 },
  };

  const previewResult = await api("/api/migration/preview", "POST", backup, cookie);
  assert.equal(previewResult.response.status, 200, JSON.stringify(previewResult.data));
  const preview = previewResult.data;
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.writesPerformed, false);
  assert.equal(preview.valid, true, JSON.stringify(preview.errors));
  assert.equal(preview.importPlan.valid, true, JSON.stringify(preview.importPlan.issues));
  assert.equal(preview.relationshipReport.valid, true, JSON.stringify(preview.relationshipReport.issues));

  const adminMatch = preview.accountReconciliation.items.find((item: any) => item.sourceUserId === "local-admin");
  const employeeMatch = preview.accountReconciliation.items.find((item: any) => item.sourceUserId === "local-agent");
  assert.equal(adminMatch?.status, "primary_admin_confirmation_required");
  assert.equal(adminMatch?.targetUserId, adminId);
  assert.equal(employeeMatch?.status, "create_new");

  const userMapping = {
    "local-admin": adminId,
    "local-agent": "local-agent",
  };
  const prepareBody = {
    backup,
    sourceDigest: preview.digest,
    primaryAdminSourceId: "local-admin",
    primaryAdminTargetId: adminId,
    userMapping,
  };
  const prepared = await api("/api/migration/prepare", "POST", prepareBody, cookie);
  assert.equal(prepared.response.status, 201, JSON.stringify(prepared.data));
  const batchId = prepared.data.batchId as string;
  assert.ok(batchId);
  assert.deepEqual(prepared.data.newUserTargetIds, ["local-agent"]);
  assert.deepEqual(prepared.data.userMapping, userMapping);

  const blockedBootstrap = await api("/api/data/bootstrap", "GET", undefined, cookie);
  assert.equal(blockedBootstrap.response.status, 503);
  assert.equal(blockedBootstrap.data.error, "migration_in_progress");

  const blockedUserCreate = await api("/api/users", "POST", {
    username: "other.employee",
    fullName: "Other Employee",
    role: "employee",
    password: "Test-Only-Employee-Password-2026!",
    email: "other@example.test",
  }, cookie);
  assert.equal(blockedUserCreate.response.status, 503);
  assert.equal(blockedUserCreate.data.error, "migration_in_progress");

  const incompleteFinalize = await api("/api/migration/finalize", "POST", { batchId }, cookie);
  assert.equal(incompleteFinalize.response.status, 409);
  assert.equal(incompleteFinalize.data.error, "migration_chunks_incomplete");

  const plan = buildMigrationImportPlan(backup.entries, prepared.data.userMapping, new Set(prepared.data.newUserTargetIds));
  assert.equal(plan.valid, true, JSON.stringify(plan.issues));
  const manifest = await buildMigrationImportManifest(plan, preview.digest);
  assert.equal(manifest.totalRecordCount, 11);
  assert.equal(manifest.chunks.length, 6);
  assert.equal(manifest.chunks[0].target, "users");

  for (let index = 0; index < plan.chunks.length; index += 1) {
    const chunk = plan.chunks[index];
    const descriptor = manifest.chunks.find((item) => item.chunkKey === chunk.chunkKey);
    assert.ok(descriptor);
    const uploaded = await api("/api/migration/chunk", "POST", {
      batchId,
      chunk,
      contentDigest: descriptor.contentDigest,
    }, cookie);
    assert.equal(uploaded.response.status, 200, JSON.stringify(uploaded.data));
    assert.ok(["imported", "already_imported"].includes(uploaded.data.status));

    if (index === 0) {
      // A second prepare after the new user exists must return the original
      // mapping/new-user list from D1, not the now-changed preview mapping.
      const resumed = await api("/api/migration/prepare", "POST", {
        ...prepareBody,
        userMapping: { "local-admin": adminId, "local-agent": "local-agent" },
      }, cookie);
      assert.equal(resumed.response.status, 200, JSON.stringify(resumed.data));
      assert.equal(resumed.data.batchId, batchId);
      assert.equal(resumed.data.resumed, true);
      assert.deepEqual(resumed.data.newUserTargetIds, ["local-agent"]);

      const retry = await api("/api/migration/chunk", "POST", {
        batchId,
        chunk,
        contentDigest: descriptor.contentDigest,
      }, cookie);
      assert.equal(retry.response.status, 200);
      assert.equal(retry.data.status, "already_imported");
    }
  }

  const finalized = await api("/api/migration/finalize", "POST", { batchId }, cookie);
  assert.equal(finalized.response.status, 200, JSON.stringify(finalized.data));
  assert.equal(finalized.data.status, "completed");

  const populatedBootstrap = await api("/api/data/bootstrap", "GET", undefined, cookie);
  assert.equal(populatedBootstrap.response.status, 200, JSON.stringify(populatedBootstrap.data));
  assert.equal(populatedBootstrap.data.data.companies.length, 1);
  assert.equal(populatedBootstrap.data.users.length, 2);
  assert.equal(populatedBootstrap.data.data.teams.length, 1);
  assert.equal(populatedBootstrap.data.data.schedules.length, 1);
  assert.equal(populatedBootstrap.data.data.schedules[0].userId, "local-agent");

  const rolledBack = await api("/api/migration/rollback", "POST", {
    batchId,
    backup,
    sourceDigest: preview.digest,
  }, cookie);
  assert.equal(rolledBack.response.status, 200, JSON.stringify(rolledBack.data));
  assert.equal(rolledBack.data.status, "rolled_back");

  const restoredBootstrap = await api("/api/data/bootstrap", "GET", undefined, cookie);
  assert.equal(restoredBootstrap.response.status, 200, JSON.stringify(restoredBootstrap.data));
  assert.equal(restoredBootstrap.data.data.companies.length, 0);
  assert.equal(restoredBootstrap.data.users.length, 1);
  assert.equal(restoredBootstrap.data.data.teams.length, 0);
  assert.equal(restoredBootstrap.data.data.schedules.length, 0);

  const createCompanyBody = {
    operationId: "operation-create-company-0001",
    operations: [{
      operation: "create",
      collection: "companies",
      recordId: "company-2",
      payload: { id: "company-2", name: "Temporary Company", archived: false, createdAt: "2026-12-24T12:00:00.000Z" },
    }],
  };
  const createdCompany = await api("/api/data/mutations", "POST", createCompanyBody, cookie);
  assert.equal(createdCompany.response.status, 200, JSON.stringify(createdCompany.data));
  const replayedCompany = await api("/api/data/mutations", "POST", createCompanyBody, cookie);
  assert.equal(replayedCompany.response.status, 200, JSON.stringify(replayedCompany.data));
  assert.equal(replayedCompany.data.replayed, true);
  const conflictingReplay = await api("/api/data/mutations", "POST", {
    ...createCompanyBody,
    operations: [{
      operation: "create",
      collection: "companies",
      recordId: "company-2",
      payload: { id: "company-2", name: "Different Company", archived: false, createdAt: "2026-12-24T12:00:00.000Z" },
    }],
  }, cookie);
  assert.equal(conflictingReplay.response.status, 409);
  assert.equal(conflictingReplay.data.error, "operation_id_conflict");
  const createVersion = createdCompany.data.results[0].updatedAt as string;
  assert.ok(createVersion);

  const missingReference = await api("/api/data/mutations", "POST", {
    operationId: "operation-missing-reference-0001",
    operations: [{
      operation: "create",
      collection: "reference_times",
      recordId: "reference-missing-task",
      payload: { id: "reference-missing-task", companyId: "company-2", taskId: "missing-task", referenceMinutes: 10 },
    }],
  }, cookie);
  assert.equal(missingReference.response.status, 409);
  assert.equal(missingReference.data.error, "data_mutation_conflict");

  const createdTask = await api("/api/data/mutations", "POST", {
    operationId: "operation-create-task-0001",
    operations: [{
      operation: "create",
      collection: "tasks",
      recordId: "task-2",
      payload: { id: "task-2", name: "Temporary Task", archived: false, createdAt: "2026-12-24T12:00:00.000Z" },
    }],
  }, cookie);
  assert.equal(createdTask.response.status, 200, JSON.stringify(createdTask.data));
  const taskVersion = createdTask.data.results[0].updatedAt as string;

  const missingTaskMap = await api("/api/data/mutations", "POST", {
    operationId: "operation-missing-task-map-0001",
    operations: [{
      operation: "create",
      collection: "company_task_map",
      recordId: "company-2",
      payload: { id: "company-2", taskIds: ["missing-task"] },
    }],
  }, cookie);
  assert.equal(missingTaskMap.response.status, 409);

  const createdTaskMap = await api("/api/data/mutations", "POST", {
    operationId: "operation-create-task-map-0001",
    operations: [{
      operation: "create",
      collection: "company_task_map",
      recordId: "company-2",
      payload: { id: "company-2", taskIds: ["task-2"] },
    }],
  }, cookie);
  assert.equal(createdTaskMap.response.status, 200, JSON.stringify(createdTaskMap.data));
  const taskMapVersion = createdTaskMap.data.results[0].updatedAt as string;

  const createdReference = await api("/api/data/mutations", "POST", {
    operationId: "operation-create-reference-0001",
    operations: [{
      operation: "create",
      collection: "reference_times",
      recordId: "reference-2",
      payload: { id: "reference-2", companyId: "company-2", taskId: "task-2", referenceMinutes: 8 },
    }],
  }, cookie);
  assert.equal(createdReference.response.status, 200, JSON.stringify(createdReference.data));
  const referenceVersion = createdReference.data.results[0].updatedAt as string;

  const blockedCompanyDelete = await api("/api/data/mutations", "POST", {
    operationId: "operation-block-company-delete-0001",
    operations: [{
      operation: "delete",
      collection: "companies",
      recordId: "company-2",
      expectedUpdatedAt: createVersion,
    }],
  }, cookie);
  assert.equal(blockedCompanyDelete.response.status, 409);

  const blockedTaskDelete = await api("/api/data/mutations", "POST", {
    operationId: "operation-block-task-delete-0001",
    operations: [{
      operation: "delete",
      collection: "tasks",
      recordId: "task-2",
      expectedUpdatedAt: taskVersion,
    }],
  }, cookie);
  assert.equal(blockedTaskDelete.response.status, 409);

  const deletedReference = await api("/api/data/mutations", "POST", {
    operationId: "operation-delete-reference-0001",
    operations: [{
      operation: "delete",
      collection: "reference_times",
      recordId: "reference-2",
      expectedUpdatedAt: referenceVersion,
    }],
  }, cookie);
  assert.equal(deletedReference.response.status, 200, JSON.stringify(deletedReference.data));

  const deletedTaskMap = await api("/api/data/mutations", "POST", {
    operationId: "operation-delete-task-map-0001",
    operations: [{
      operation: "delete",
      collection: "company_task_map",
      recordId: "company-2",
      expectedUpdatedAt: taskMapVersion,
    }],
  }, cookie);
  assert.equal(deletedTaskMap.response.status, 200, JSON.stringify(deletedTaskMap.data));

  const deletedTask = await api("/api/data/mutations", "POST", {
    operationId: "operation-delete-task-0001",
    operations: [{
      operation: "delete",
      collection: "tasks",
      recordId: "task-2",
      expectedUpdatedAt: taskVersion,
    }],
  }, cookie);
  assert.equal(deletedTask.response.status, 200, JSON.stringify(deletedTask.data));

  const updatedCompany = await api("/api/data/mutations", "POST", {
    operationId: "operation-update-company-0001",
    operations: [{
      operation: "update",
      collection: "companies",
      recordId: "company-2",
      payload: { id: "company-2", name: "Updated Temporary Company", archived: false, createdAt: "2026-12-24T12:00:00.000Z" },
      expectedUpdatedAt: createVersion,
    }],
  }, cookie);
  assert.equal(updatedCompany.response.status, 200, JSON.stringify(updatedCompany.data));
  const updateVersion = updatedCompany.data.results[0].updatedAt as string;
  assert.ok(updateVersion);
  assert.notEqual(updateVersion, createVersion);

  const staleUpdate = await api("/api/data/mutations", "POST", {
    operationId: "operation-stale-company-0001",
    operations: [{
      operation: "update",
      collection: "companies",
      recordId: "company-2",
      payload: { id: "company-2", name: "Stale overwrite", archived: false, createdAt: "2026-12-24T12:00:00.000Z" },
      expectedUpdatedAt: createVersion,
    }],
  }, cookie);
  assert.equal(staleUpdate.response.status, 409);
  assert.equal(staleUpdate.data.error, "data_record_version_conflict");

  const deletedCompany = await api("/api/data/mutations", "POST", {
    operationId: "operation-delete-company-0001",
    operations: [{
      operation: "delete",
      collection: "companies",
      recordId: "company-2",
      expectedUpdatedAt: updateVersion,
    }],
  }, cookie);
  assert.equal(deletedCompany.response.status, 200, JSON.stringify(deletedCompany.data));
  assert.equal(deletedCompany.data.results[0].updatedAt, null);

  const afterGlobalMutations = await api("/api/data/bootstrap", "GET", undefined, cookie);
  assert.equal(afterGlobalMutations.response.status, 200);
  assert.equal(afterGlobalMutations.data.data.companies.length, 0);

  const retryPrepare = await api("/api/migration/prepare", "POST", prepareBody, cookie);
  assert.equal(retryPrepare.response.status, 201, JSON.stringify(retryPrepare.data));
  const retryBatchId = retryPrepare.data.batchId as string;
  assert.notEqual(retryBatchId, batchId);

  const retryPlan = buildMigrationImportPlan(backup.entries, retryPrepare.data.userMapping, new Set(retryPrepare.data.newUserTargetIds));
  assert.equal(retryPlan.valid, true, JSON.stringify(retryPlan.issues));
  const retryManifest = await buildMigrationImportManifest(retryPlan, preview.digest);
  for (const chunk of retryPlan.chunks) {
    const descriptor = retryManifest.chunks.find((item) => item.chunkKey === chunk.chunkKey);
    assert.ok(descriptor);
    const uploaded = await api("/api/migration/chunk", "POST", {
      batchId: retryBatchId,
      chunk,
      contentDigest: descriptor.contentDigest,
    }, cookie);
    assert.equal(uploaded.response.status, 200, JSON.stringify(uploaded.data));
  }
  const retryFinalized = await api("/api/migration/finalize", "POST", { batchId: retryBatchId }, cookie);
  assert.equal(retryFinalized.response.status, 200, JSON.stringify(retryFinalized.data));

  // Mutate an imported row through the local D1 CLI. Rollback must reject the
  // whole batch and preserve every row rather than partially deleting it.
  execFileSync("npx", [
    "--yes", "wrangler@4", "d1", "execute", "owtrackers-test", "--local",
    "--config", "cloudflare/wrangler.test.toml",
    "--command",
    "UPDATE app_records SET payload = json_set(payload, '$.name', 'Changed after import') WHERE collection = 'companies' AND record_id = 'company-1'",
  ], { stdio: "pipe" });

  const refusedRollback = await api("/api/migration/rollback", "POST", {
    batchId: retryBatchId,
    backup,
    sourceDigest: preview.digest,
  }, cookie);
  assert.equal(refusedRollback.response.status, 409, JSON.stringify(refusedRollback.data));
  assert.equal(refusedRollback.data.error, "rollback_precondition_failed");

  const preservedBootstrap = await api("/api/data/bootstrap", "GET", undefined, cookie);
  assert.equal(preservedBootstrap.response.status, 200, JSON.stringify(preservedBootstrap.data));
  assert.equal(preservedBootstrap.data.data.companies.length, 1);
  assert.equal(preservedBootstrap.data.data.companies[0].name, "Changed after import");
  assert.equal(preservedBootstrap.data.users.length, 2);

  const preservedState = await api("/api/migration/state?batchId=" + encodeURIComponent(retryBatchId), "GET", undefined, cookie);
  assert.equal(preservedState.response.status, 200);
  assert.equal(preservedState.data.status, "completed");

  const projectForAssignments = await api("/api/data/mutations", "POST", {
    operationId: "operation-create-assignment-project-001",
    operations: [{
      operation: "create",
      collection: "projects",
      recordId: "project-assignment-1",
      payload: {
        id: "project-assignment-1", name: "Assignment Project", code: "ASSIGN-001",
        description: "", active: true, assignedTeamIds: ["team-1"],
        addedEmployeeIds: [], excludedEmployeeIds: [],
        currentFormVersionId: "form-assignment-1", currentFormVersionNumber: 1,
        formVersions: [{
          id: "form-assignment-1", projectId: "project-assignment-1", versionNumber: 1,
          fields: [{
            id: "field-assignment-1", label: "Référence dossier", type: "short_text",
            required: true, active: true, order: 1, options: [],
          }],
          publishedAt: "2026-12-24T12:00:00.000Z",
          publishedById: adminId, publishedByName: "Admin",
        }],
        createdAt: "2026-12-24T12:00:00.000Z", createdByName: "Admin",
        updatedAt: "2026-12-24T12:00:00.000Z", companies: [], tasks: [],
      },
    }],
  }, cookie);
  assert.equal(projectForAssignments.response.status, 200, JSON.stringify(projectForAssignments.data));

  const createEmployeeBody = {
    operationId: "operation-create-schedule-employee-001",
    matricule: "SCHEDULE-EMP-001",
    assignedProjectIds: ["project-assignment-1"],
    fullName: "Schedule Employee",
    role: "employee",
    password: "Schedule-Employee-Password-2026!",
    profile: {
      site: "Siège",
      teamId: "",
      supervisorId: "",
      plannedStart: "08:30",
      plannedEnd: "17:00",
      restDays: ["Samedi", "Dimanche"],
    },
  };
  const createdEmployee = await api("/api/users", "POST", createEmployeeBody, cookie);
  assert.equal(createdEmployee.response.status, 201, JSON.stringify(createdEmployee.data));
  const createdEmployeeId = createdEmployee.data.user.id as string;
  const employeeLogin = await api("/api/auth/login", "POST", {
    identifier: "SCHEDULE-EMP-001",
    password: "Schedule-Employee-Password-2026!",
  });
  assert.equal(employeeLogin.response.status, 200, JSON.stringify(employeeLogin.data));
  const employeeCookieHeader = employeeLogin.response.headers.get("set-cookie");
  assert.ok(employeeCookieHeader, "employee login must issue a session cookie");
  const employeeCookie = employeeCookieHeader.split(";")[0];
  const shiftTransitionBody = {
    operationId: "operation-employee-shift-present-001",
    status: "present",
  };
  const shiftTransition = await api("/api/shift/transition", "POST", shiftTransitionBody, employeeCookie);
  assert.equal(shiftTransition.response.status, 200, JSON.stringify(shiftTransition.data));
  assert.equal(shiftTransition.data.shiftState.serviceStatus, "present");
  assert.ok(shiftTransition.data.shiftState.shiftStartTime);
  const shiftTransitionReplay = await api("/api/shift/transition", "POST", shiftTransitionBody, employeeCookie);
  assert.equal(shiftTransitionReplay.response.status, 200, JSON.stringify(shiftTransitionReplay.data));
  assert.equal(shiftTransitionReplay.data.replayed, true);
  const shiftTransitionConflict = await api("/api/shift/transition", "POST", {
    ...shiftTransitionBody,
    status: "absent",
  }, employeeCookie);
  assert.equal(shiftTransitionConflict.response.status, 409);
  const employeeAfterShift = await api("/api/users", "GET", undefined, cookie);
  const shiftedEmployee = employeeAfterShift.data.users.find((user: any) => user.id === createdEmployeeId);
  assert.equal(shiftedEmployee.status, "present");
  const replayedEmployee = await api("/api/users", "POST", createEmployeeBody, cookie);
  assert.equal(replayedEmployee.response.status, 200, JSON.stringify(replayedEmployee.data));
  assert.equal(replayedEmployee.data.replayed, true);
  assert.equal(replayedEmployee.data.user.id, createdEmployeeId);
  const conflictingEmployeeReplay = await api("/api/users", "POST", {
    ...createEmployeeBody,
    matricule: "SCHEDULE-EMP-DIFFERENT",
  }, cookie);
  assert.equal(conflictingEmployeeReplay.response.status, 409);
  assert.equal(conflictingEmployeeReplay.data.error, "operation_id_conflict");
  const scheduleBootstrap = await api("/api/data/bootstrap", "GET", undefined, cookie);
  assert.equal(scheduleBootstrap.response.status, 200, JSON.stringify(scheduleBootstrap.data));
  const createdSchedule = scheduleBootstrap.data.data.schedules.find((item: any) => item.userId === createdEmployeeId);
  assert.ok(createdSchedule);
  assert.equal(createdSchedule.teamId, "");
  assert.equal(createdSchedule.employeeName, "Schedule Employee");
  assert.equal(createdSchedule.isCustom, true);
  const projectAfterCreate = scheduleBootstrap.data.data.projects.find((item: any) => item.id === "project-assignment-1");
  assert.ok(projectAfterCreate.addedEmployeeIds.includes(createdEmployeeId));

  const updateEmployeeBody = {
    operationId: "operation-update-schedule-employee-001",
    userId: createdEmployeeId,
    matricule: "SCHEDULE-EMP-001",
    fullName: "Schedule Employee",
    role: "employee",
    accountStatus: "actif",
    assignedProjectIds: [],
    profile: { plannedStart: "09:00" },
  };
  const updatedEmployee = await api("/api/users/update", "POST", updateEmployeeBody, cookie);
  assert.equal(updatedEmployee.response.status, 200, JSON.stringify(updatedEmployee.data));
  const replayedEmployeeUpdate = await api("/api/users/update", "POST", updateEmployeeBody, cookie);
  assert.equal(replayedEmployeeUpdate.response.status, 200, JSON.stringify(replayedEmployeeUpdate.data));
  assert.equal(replayedEmployeeUpdate.data.replayed, true);
  const conflictingEmployeeUpdate = await api("/api/users/update", "POST", {
    ...updateEmployeeBody,
    profile: { plannedStart: "10:00" },
  }, cookie);
  assert.equal(conflictingEmployeeUpdate.response.status, 409);
  assert.equal(conflictingEmployeeUpdate.data.error, "operation_id_conflict");
  const updatedScheduleBootstrap = await api("/api/data/bootstrap", "GET", undefined, cookie);
  const updatedSchedule = updatedScheduleBootstrap.data.data.schedules.find((item: any) => item.userId === createdEmployeeId);
  assert.equal(updatedSchedule.plannedStart, "09:00");
  const projectAfterUpdate = updatedScheduleBootstrap.data.data.projects.find((item: any) => item.id === "project-assignment-1");
  assert.equal(projectAfterUpdate.addedEmployeeIds.includes(createdEmployeeId), false);

  const promotedEmployee = await api("/api/users/update", "POST", {
    operationId: "operation-promote-schedule-employee-001",
    userId: createdEmployeeId,
    matricule: "SCHEDULE-EMP-001",
    fullName: "Schedule Employee",
    role: "manager",
    accountStatus: "actif",
  }, cookie);
  assert.equal(promotedEmployee.response.status, 200, JSON.stringify(promotedEmployee.data));
  const scheduleAfterPromotion = await api("/api/data/bootstrap", "GET", undefined, cookie);
  assert.equal(
    scheduleAfterPromotion.data.data.schedules.some((item: any) => item.userId === createdEmployeeId),
    false,
  );

  const invalidTeamEmployee = await api("/api/users", "POST", {
    operationId: "operation-invalid-team-employee-001",
    matricule: "SCHEDULE-EMP-002",
    fullName: "Invalid Team Employee",
    role: "employee",
    password: "Schedule-Employee-Password-2026!",
    profile: { teamId: "missing-team", plannedStart: "08:30", plannedEnd: "17:00" },
  }, cookie);
  assert.equal(invalidTeamEmployee.response.status, 400);
  assert.equal(invalidTeamEmployee.data.error, "invalid_team");

  const createdManager = await api("/api/users", "POST", {
    operationId: "operation-create-manager-001",
    username: "teammanager",
    matricule: "MANAGER-001",
    fullName: "Team Manager",
    role: "manager",
    password: "Team-Manager-Password-2026!",
  }, cookie);
  assert.equal(createdManager.response.status, 201, JSON.stringify(createdManager.data));

  const managerLogin = await api("/api/auth/login", "POST", {
    identifier: "teammanager",
    password: "Team-Manager-Password-2026!",
  });
  assert.equal(managerLogin.response.status, 200, JSON.stringify(managerLogin.data));
  const managerCookieHeader = managerLogin.response.headers.get("set-cookie");
  assert.ok(managerCookieHeader, "manager login must issue a session cookie");
  const managerCookie = managerCookieHeader.split(";")[0];

  const managerCreatedEmployee = await api("/api/users", "POST", {
    operationId: "operation-manager-create-employee-001",
    matricule: "MANAGER-EMP-001",
    assignedProjectIds: ["project-assignment-1"],
    fullName: "Manager Created Employee",
    role: "employee",
    password: "Manager-Created-Employee-2026!",
    profile: { teamId: "", plannedStart: "08:00", plannedEnd: "17:00" },
  }, managerCookie);
  assert.equal(managerCreatedEmployee.response.status, 201, JSON.stringify(managerCreatedEmployee.data));
  const managerEmployeeId = managerCreatedEmployee.data.user.id as string;
  const managerUpdateEmployeeBody = {
    operationId: "operation-manager-update-employee-001",
    userId: managerEmployeeId,
    assignedProjectIds: [],
    profile: { plannedStart: "09:30" },
  };
  const managerUpdatedEmployee = await api("/api/users/update", "POST", managerUpdateEmployeeBody, managerCookie);
  assert.equal(managerUpdatedEmployee.response.status, 200, JSON.stringify(managerUpdatedEmployee.data));
  const managerUpdateReplay = await api("/api/users/update", "POST", managerUpdateEmployeeBody, managerCookie);
  assert.equal(managerUpdateReplay.response.status, 200, JSON.stringify(managerUpdateReplay.data));
  assert.equal(managerUpdateReplay.data.replayed, true);
  const afterManagerProjectSync = await api("/api/data/bootstrap", "GET", undefined, cookie);
  const assignmentProject = afterManagerProjectSync.data.data.projects.find((item: any) => item.id === "project-assignment-1");
  assert.equal(assignmentProject.addedEmployeeIds.includes(managerEmployeeId), false);

  const managerCannotUpdateManager = await api("/api/users/update", "POST", {
    operationId: "operation-manager-update-manager-001",
    userId: createdManager.data.user.id,
    role: "manager",
  }, managerCookie);
  assert.equal(managerCannotUpdateManager.response.status, 403);

  const managerCannotCreateManager = await api("/api/users", "POST", {
    operationId: "operation-manager-create-manager-001",
    matricule: "MANAGER-002",
    fullName: "Second Manager",
    role: "manager",
    password: "Second-Manager-Password-2026!",
  }, managerCookie);
  assert.equal(managerCannotCreateManager.response.status, 403);
  const managerCannotListAllUsers = await api("/api/users", "GET", undefined, managerCookie);
  assert.equal(managerCannotListAllUsers.response.status, 403);

  const excelImportBody = {
    operationId: "operation-excel-import-001",
    rows: [
      { rowNumber: 2, fullName: "Imported Employee One", matricule: "IMPORT-001", rawRole: "Employé", rawProjects: "ASSIGN-001" },
      { rowNumber: 3, fullName: "Imported Supervisor Two", matricule: "IMPORT-002", role: "supervisor", projectIds: ["project-assignment-1"] },
      { rowNumber: 4, fullName: "Imported Manager Three", matricule: "IMPORT-003", role: "manager", projectIds: ["project-assignment-1"] },
      { rowNumber: 5, fullName: "Existing Duplicate", matricule: "SCHEDULE-EMP-001", role: "employee", projectIds: ["project-assignment-1"] },
      { rowNumber: 6, fullName: "Admin Not Allowed", matricule: "IMPORT-ADMIN", role: "admin", projectIds: ["project-assignment-1"] },
      { rowNumber: 7, fullName: "Missing Project", matricule: "IMPORT-004", role: "employee", projectIds: ["missing-project"] },
      { rowNumber: 8, fullName: "Duplicate In Batch", matricule: "IMPORT-001", role: "employee", projectIds: ["project-assignment-1"] },
    ],
  };
  const excelImport = await api("/api/users/import", "POST", excelImportBody, cookie);
  assert.equal(excelImport.response.status, 200, JSON.stringify(excelImport.data));
  assert.equal(excelImport.data.createdCount, 3);
  assert.equal(excelImport.data.rejectedCount, 4);
  const excelReplay = await api("/api/users/import", "POST", excelImportBody, cookie);
  assert.equal(excelReplay.response.status, 200, JSON.stringify(excelReplay.data));
  assert.equal(excelReplay.data.replayed, true);
  assert.deepEqual(
    excelReplay.data.createdAccounts.map((account: any) => account.id),
    excelImport.data.createdAccounts.map((account: any) => account.id),
  );
  const excelConflict = await api("/api/users/import", "POST", {
    ...excelImportBody,
    rows: [{ rowNumber: 2, fullName: "Different Employee", matricule: "IMPORT-DIFFERENT", role: "employee", projectIds: ["project-assignment-1"] }],
  }, cookie);
  assert.equal(excelConflict.response.status, 409);

  const importedEmployeeId = excelImport.data.createdAccounts.find((account: any) => account.matricule === "IMPORT-001").id as string;
  const importedSupervisorId = excelImport.data.createdAccounts.find((account: any) => account.matricule === "IMPORT-002").id as string;
  const importedManagerId = excelImport.data.createdAccounts.find((account: any) => account.matricule === "IMPORT-003").id as string;
  const importedBootstrap = await api("/api/data/bootstrap", "GET", undefined, cookie);
  const importedSchedules = importedBootstrap.data.data.schedules;
  assert.ok(importedSchedules.some((schedule: any) => schedule.userId === importedEmployeeId));
  assert.ok(importedSchedules.some((schedule: any) => schedule.userId === importedSupervisorId));
  assert.equal(importedSchedules.some((schedule: any) => schedule.userId === importedManagerId), false);
  const importedProject = importedBootstrap.data.data.projects.find((project: any) => project.id === "project-assignment-1");
  assert.ok(importedProject.addedEmployeeIds.includes(importedEmployeeId));
  assert.ok(importedProject.addedEmployeeIds.includes(importedSupervisorId));
  assert.ok(importedProject.addedEmployeeIds.includes(importedManagerId));

  const managerExcelImport = await api("/api/users/import", "POST", {
    operationId: "operation-manager-excel-import-001",
    rows: [{ rowNumber: 2, fullName: "Manager Cannot Import Manager", matricule: "MAN-IMPORT-001", role: "manager", projectIds: ["project-assignment-1"] }],
  }, managerCookie);
  assert.equal(managerExcelImport.response.status, 200, JSON.stringify(managerExcelImport.data));
  assert.equal(managerExcelImport.data.createdCount, 0);
  assert.equal(managerExcelImport.data.rejectedCount, 1);

  const importedEmployeeLogin = await api("/api/auth/login", "POST", {
    identifier: "IMPORT-001",
    password: "2026-OWT-IMPORT-001",
  });
  assert.equal(importedEmployeeLogin.response.status, 200, JSON.stringify(importedEmployeeLogin.data));
  const importedEmployeeCookieHeader = importedEmployeeLogin.response.headers.get("set-cookie");
  assert.ok(importedEmployeeCookieHeader);
  const importedEmployeeCookie = importedEmployeeCookieHeader.split(";")[0];
  const startTreatmentBody = {
    operationId: "operation-imported-employee-start-treatment-001",
    projectId: "project-assignment-1",
  };
  const startedTreatment = await api("/api/shift/start-treatment", "POST", startTreatmentBody, importedEmployeeCookie);
  assert.equal(startedTreatment.response.status, 200, JSON.stringify(startedTreatment.data));
  assert.equal(startedTreatment.data.shiftState.serviceStatus, "in_treatment");
  assert.equal(startedTreatment.data.shiftState.activeTimer.projectId, "project-assignment-1");
  assert.equal(startedTreatment.data.shiftState.activeTimer.formFieldsSnapshot.length, 1);
  const startedTreatmentReplay = await api("/api/shift/start-treatment", "POST", startTreatmentBody, importedEmployeeCookie);
  assert.equal(startedTreatmentReplay.response.status, 200, JSON.stringify(startedTreatmentReplay.data));
  assert.equal(startedTreatmentReplay.data.replayed, true);
  const updateActiveBody = {
    operationId: "operation-imported-employee-update-active-001",
    patch: { customResponses: { "field-assignment-1": "DOSSIER-123" } },
  };
  const updatedActive = await api("/api/shift/update-active", "POST", updateActiveBody, importedEmployeeCookie);
  assert.equal(updatedActive.response.status, 200, JSON.stringify(updatedActive.data));
  assert.equal(updatedActive.data.shiftState.activeTimer.customResponses["field-assignment-1"], "DOSSIER-123");
  const updatedActiveReplay = await api("/api/shift/update-active", "POST", updateActiveBody, importedEmployeeCookie);
  assert.equal(updatedActiveReplay.response.status, 200, JSON.stringify(updatedActiveReplay.data));
  assert.equal(updatedActiveReplay.data.replayed, true);
  const invalidActivePatch = await api("/api/shift/update-active", "POST", {
    operationId: "operation-imported-employee-invalid-active-patch-001",
    patch: { customResponses: { "unknown-field": "not allowed" } },
  }, importedEmployeeCookie);
  assert.equal(invalidActivePatch.response.status, 400);
  const absentWhileTimerActive = await api("/api/shift/transition", "POST", {
    operationId: "operation-imported-employee-absent-while-active-001",
    status: "absent",
  }, importedEmployeeCookie);
  assert.equal(absentWhileTimerActive.response.status, 409);
  assert.equal(absentWhileTimerActive.data.error, "ACTIVE_TIMER_MUST_COMPLETE_FIRST");
  const completeTreatmentBody = { operationId: "operation-imported-employee-complete-treatment-001" };
  const completedTreatment = await api("/api/shift/complete", "POST", completeTreatmentBody, importedEmployeeCookie);
  assert.equal(completedTreatment.response.status, 200, JSON.stringify(completedTreatment.data));
  assert.equal(completedTreatment.data.activity.type, "traitement");
  assert.equal(completedTreatment.data.activity.status, "en_controle");
  assert.equal(completedTreatment.data.activity.syncStatus, "synchronise");
  assert.equal(completedTreatment.data.qualityRecord.status, "en_attente");
  assert.equal(completedTreatment.data.shiftState.activeTimer, null);
  assert.equal(completedTreatment.data.shiftState.serviceStatus, "present");
  const completedTreatmentReplay = await api("/api/shift/complete", "POST", completeTreatmentBody, importedEmployeeCookie);
  assert.equal(completedTreatmentReplay.response.status, 200, JSON.stringify(completedTreatmentReplay.data));
  assert.equal(completedTreatmentReplay.data.replayed, true);
  const reviewQualityBody = {
    operationId: "operation-admin-review-quality-001",
    qualityRecordId: completedTreatment.data.qualityRecord.id,
    status: "valide_observation",
    criteriaResults: [],
    observations: "Dossier contrôlé, remarque mineure.",
  };
  const reviewedQuality = await api("/api/quality-controls/review", "POST", reviewQualityBody, cookie);
  assert.equal(reviewedQuality.response.status, 200, JSON.stringify(reviewedQuality.data));
  assert.equal(reviewedQuality.data.qualityRecord.status, "valide_observation");
  assert.equal(reviewedQuality.data.activity.status, "valide");
  const reviewedQualityReplay = await api("/api/quality-controls/review", "POST", reviewQualityBody, cookie);
  assert.equal(reviewedQualityReplay.response.status, 200, JSON.stringify(reviewedQualityReplay.data));
  assert.equal(reviewedQualityReplay.data.replayed, true);
  const createCorrectionBody = {
    operationId: "operation-imported-employee-create-correction-001",
    activityId: completedTreatment.data.activity.id,
    reason: "Le dossier nécessite une correction complémentaire.",
  };
  const createdCorrection = await api("/api/correction-requests", "POST", createCorrectionBody, importedEmployeeCookie);
  assert.equal(createdCorrection.response.status, 200, JSON.stringify(createdCorrection.data));
  assert.equal(createdCorrection.data.request.status, "en_attente");
  const createdCorrectionReplay = await api("/api/correction-requests", "POST", createCorrectionBody, importedEmployeeCookie);
  assert.equal(createdCorrectionReplay.response.status, 200, JSON.stringify(createdCorrectionReplay.data));
  assert.equal(createdCorrectionReplay.data.replayed, true);
  const correctionReviewBody = {
    operationId: "operation-admin-review-correction-001",
    requestId: createdCorrection.data.request.id,
    decision: "approuvee",
    note: "Correction autorisée.",
  };
  const reviewedCorrection = await api("/api/correction-requests/review", "POST", correctionReviewBody, cookie);
  assert.equal(reviewedCorrection.response.status, 200, JSON.stringify(reviewedCorrection.data));
  assert.equal(reviewedCorrection.data.request.status, "approuvee");
  const reviewedCorrectionReplay = await api("/api/correction-requests/review", "POST", correctionReviewBody, cookie);
  assert.equal(reviewedCorrectionReplay.response.status, 200, JSON.stringify(reviewedCorrectionReplay.data));
  assert.equal(reviewedCorrectionReplay.data.replayed, true);
  const absentAfterTreatment = await api("/api/shift/transition", "POST", {
    operationId: "operation-imported-employee-absent-after-treatment-001",
    status: "absent",
  }, importedEmployeeCookie);
  assert.equal(absentAfterTreatment.response.status, 200, JSON.stringify(absentAfterTreatment.data));

  const createOutingRequestBody = {
    operationId: "operation-imported-employee-create-outing-request-001",
    reason: "sortie_medecin",
    details: "Rendez-vous médical",
    plannedWindow: "14:00-15:00",
  };
  const createdOutingRequest = await api("/api/outing-requests", "POST", createOutingRequestBody, importedEmployeeCookie);
  assert.equal(createdOutingRequest.response.status, 200, JSON.stringify(createdOutingRequest.data));
  assert.equal(createdOutingRequest.data.request.status, "en_attente");
  const createdOutingRequestReplay = await api("/api/outing-requests", "POST", createOutingRequestBody, importedEmployeeCookie);
  assert.equal(createdOutingRequestReplay.response.status, 200, JSON.stringify(createdOutingRequestReplay.data));
  assert.equal(createdOutingRequestReplay.data.replayed, true);
  const outingRequestId = createdOutingRequest.data.request.id as string;
  const reviewOutingRequestBody = {
    operationId: "operation-admin-review-outing-request-001",
    requestId: outingRequestId,
    decision: "approuvee",
  };
  const reviewedOutingRequest = await api("/api/outing-requests/review", "POST", reviewOutingRequestBody, cookie);
  assert.equal(reviewedOutingRequest.response.status, 200, JSON.stringify(reviewedOutingRequest.data));
  assert.equal(reviewedOutingRequest.data.request.status, "approuvee");
  const reviewedOutingRequestReplay = await api("/api/outing-requests/review", "POST", reviewOutingRequestBody, cookie);
  assert.equal(reviewedOutingRequestReplay.response.status, 200, JSON.stringify(reviewedOutingRequestReplay.data));
  assert.equal(reviewedOutingRequestReplay.data.replayed, true);
  const approvedOutingStart = await api("/api/shift/start-outing", "POST", {
    operationId: "operation-imported-employee-start-approved-outing-001",
    reason: "sortie_medecin",
    authorizationRequestId: outingRequestId,
  }, importedEmployeeCookie);
  assert.equal(approvedOutingStart.response.status, 200, JSON.stringify(approvedOutingStart.data));
  assert.equal(approvedOutingStart.data.shiftState.activeTimer.authorizationStatus, "approuvee");
  const approvedOutingCompletion = await api("/api/shift/complete", "POST", {
    operationId: "operation-imported-employee-complete-approved-outing-001",
  }, importedEmployeeCookie);
  assert.equal(approvedOutingCompletion.response.status, 200, JSON.stringify(approvedOutingCompletion.data));
  assert.equal(approvedOutingCompletion.data.activity.authorizationStatus, "approuvee");

  const createLeaveBody = {
    operationId: "operation-admin-create-leave-001",
    employeeId: importedEmployeeId,
    startDate: "2026-12-25",
    endDate: "2026-12-25",
    startTime: "09:00",
    endTime: "12:00",
    motif: "Rendez-vous",
    status: "en_attente",
  };
  const createdLeave = await api("/api/leaves", "POST", createLeaveBody, cookie);
  assert.equal(createdLeave.response.status, 200, JSON.stringify(createdLeave.data));
  assert.equal(createdLeave.data.leave.status, "en_attente");
  const createdLeaveReplay = await api("/api/leaves", "POST", createLeaveBody, cookie);
  assert.equal(createdLeaveReplay.response.status, 200, JSON.stringify(createdLeaveReplay.data));
  assert.equal(createdLeaveReplay.data.replayed, true);
  const leaveId = createdLeave.data.leave.id as string;
  const approveLeaveBody = {
    operationId: "operation-admin-approve-leave-001",
    leaveId,
    status: "valide",
  };
  const approvedLeave = await api("/api/leaves/update", "POST", approveLeaveBody, cookie);
  assert.equal(approvedLeave.response.status, 200, JSON.stringify(approvedLeave.data));
  assert.equal(approvedLeave.data.leave.status, "valide");
  assert.ok(approvedLeave.data.leave.validatedAt);
  const approvedLeaveReplay = await api("/api/leaves/update", "POST", approveLeaveBody, cookie);
  assert.equal(approvedLeaveReplay.response.status, 200, JSON.stringify(approvedLeaveReplay.data));
  assert.equal(approvedLeaveReplay.data.replayed, true);
  const overlappingLeave = await api("/api/leaves", "POST", {
    ...createLeaveBody,
    operationId: "operation-admin-create-overlapping-leave-001",
    status: "valide",
  }, cookie);
  assert.equal(overlappingLeave.response.status, 409);
  assert.equal(overlappingLeave.data.error, "leave_period_conflict");

  const deniedPlanningWrite = await api("/api/planning/manual-row", "POST", {
    operationId: "operation-employee-planning-denied-001",
    weekStartYmd: "2026-12-21",
    dateYmd: "2026-12-22",
    slotIndex: 0,
    matricule: "IMPORT-001",
    employeeName: "Employee One",
    startTime: "09:00",
    endTime: "17:00",
    motif: "Test",
    remplacant: "",
  }, importedEmployeeCookie);
  assert.equal(deniedPlanningWrite.response.status, 403);
  const planningRowBody = {
    operationId: "operation-admin-planning-row-create-001",
    weekStartYmd: "2026-12-21",
    dateYmd: "2026-12-22",
    slotIndex: 0,
    matricule: "IMPORT-001",
    employeeName: "Employee One",
    startTime: "09:00",
    endTime: "17:00",
    motif: "Remplacement",
    remplacant: "IMPORT-002",
  };
  const createdPlanningRow = await api("/api/planning/manual-row", "POST", planningRowBody, cookie);
  assert.equal(createdPlanningRow.response.status, 200, JSON.stringify(createdPlanningRow.data));
  assert.equal(createdPlanningRow.data.row.matricule, "IMPORT-001");
  const createdPlanningRowReplay = await api("/api/planning/manual-row", "POST", planningRowBody, cookie);
  assert.equal(createdPlanningRowReplay.response.status, 200, JSON.stringify(createdPlanningRowReplay.data));
  assert.equal(createdPlanningRowReplay.data.replayed, true);
  const updatedPlanningRow = await api("/api/planning/manual-row", "POST", {
    ...planningRowBody,
    operationId: "operation-admin-planning-row-update-001",
    motif: "Remplacement confirmé",
  }, cookie);
  assert.equal(updatedPlanningRow.response.status, 200, JSON.stringify(updatedPlanningRow.data));
  assert.equal(updatedPlanningRow.data.row.motif, "Remplacement confirmé");
  const deletedPlanningRow = await api("/api/planning/manual-row", "POST", {
    ...planningRowBody,
    operationId: "operation-admin-planning-row-delete-001",
    matricule: "",
    employeeName: "",
    startTime: "",
    endTime: "",
    motif: "",
    remplacant: "",
  }, cookie);
  assert.equal(deletedPlanningRow.response.status, 200, JSON.stringify(deletedPlanningRow.data));
  assert.equal(deletedPlanningRow.data.deleted, true);
  const addPlanningDayBody = {
    operationId: "operation-admin-planning-day-add-001",
    dateYmd: "2026-12-22",
  };
  const addedPlanningDay = await api("/api/planning/day-row/add", "POST", addPlanningDayBody, cookie);
  assert.equal(addedPlanningDay.response.status, 200, JSON.stringify(addedPlanningDay.data));
  assert.equal(addedPlanningDay.data.count, 11);
  const addedPlanningDayReplay = await api("/api/planning/day-row/add", "POST", addPlanningDayBody, cookie);
  assert.equal(addedPlanningDayReplay.response.status, 200, JSON.stringify(addedPlanningDayReplay.data));
  assert.equal(addedPlanningDayReplay.data.replayed, true);
  for (const slotIndex of [10, 11]) {
    const extraRow = await api("/api/planning/manual-row", "POST", {
      ...planningRowBody,
      operationId: `operation-admin-planning-extra-${slotIndex}-001`,
      slotIndex,
    }, cookie);
    assert.equal(extraRow.response.status, 200, JSON.stringify(extraRow.data));
  }
  const deletedExtraPlanningRow = await api("/api/planning/manual-row/delete", "POST", {
    operationId: "operation-admin-planning-extra-delete-001",
    dateYmd: "2026-12-22",
    slotIndex: 10,
  }, cookie);
  assert.equal(deletedExtraPlanningRow.response.status, 200, JSON.stringify(deletedExtraPlanningRow.data));
  assert.equal(deletedExtraPlanningRow.data.count, 11);
  const planningBootstrap = await api("/api/data/bootstrap", "GET", undefined, cookie);
  assert.equal(planningBootstrap.response.status, 200, JSON.stringify(planningBootstrap.data));
  assert.ok(planningBootstrap.data.data.planning_manual_rows.some((row: any) =>
    row.dateYmd === "2026-12-22" && row.slotIndex === 10 && row.motif === "Remplacement"
  ));

  const grantPlanningAccess = await api("/api/planning/access", "POST", {
    operationId: "operation-admin-planning-access-grant-001",
    userId: importedEmployeeId,
    authorized: true,
  }, cookie);
  assert.equal(grantPlanningAccess.response.status, 200, JSON.stringify(grantPlanningAccess.data));
  const employeePlanningWrite = await api("/api/planning/manual-row", "POST", {
    operationId: "operation-employee-planning-allowed-001",
    weekStartYmd: "2026-12-21",
    dateYmd: "2026-12-23",
    slotIndex: 0,
    matricule: "IMPORT-001",
    employeeName: "Employee One",
    startTime: "08:00",
    endTime: "16:00",
    motif: "Planning autorisé",
    remplacant: "",
  }, importedEmployeeCookie);
  assert.equal(employeePlanningWrite.response.status, 200, JSON.stringify(employeePlanningWrite.data));
  const revokePlanningAccess = await api("/api/planning/access", "POST", {
    operationId: "operation-admin-planning-access-revoke-001",
    userId: importedEmployeeId,
    authorized: false,
  }, cookie);
  assert.equal(revokePlanningAccess.response.status, 200, JSON.stringify(revokePlanningAccess.data));
  const employeePlanningDeniedAgain = await api("/api/planning/manual-row", "POST", {
    operationId: "operation-employee-planning-revoked-001",
    weekStartYmd: "2026-12-21",
    dateYmd: "2026-12-23",
    slotIndex: 1,
    matricule: "IMPORT-001",
    employeeName: "Employee One",
    startTime: "08:00",
    endTime: "16:00",
    motif: "Accès révoqué",
    remplacant: "",
  }, importedEmployeeCookie);
  assert.equal(employeePlanningDeniedAgain.response.status, 403);

  const scheduleBody = {
    operationId: "operation-admin-schedule-save-001",
    userId: importedEmployeeId,
    plannedStart: "08:00",
    plannedEnd: "16:30",
    restDays: ["Samedi", "Dimanche"],
    isCustom: true,
    exceptionNote: "Horaire de test",
  };
  const savedSchedule = await api("/api/schedules/save", "POST", scheduleBody, cookie);
  assert.equal(savedSchedule.response.status, 200, JSON.stringify(savedSchedule.data));
  assert.equal(savedSchedule.data.schedule.plannedStart, "08:00");
  assert.deepEqual(savedSchedule.data.schedule.restDays, ["Samedi", "Dimanche"]);
  const savedScheduleReplay = await api("/api/schedules/save", "POST", scheduleBody, cookie);
  assert.equal(savedScheduleReplay.response.status, 200, JSON.stringify(savedScheduleReplay.data));
  assert.equal(savedScheduleReplay.data.replayed, true);
  const deniedEmployeeScheduleEdit = await api("/api/schedules/save", "POST", {
    ...scheduleBody,
    operationId: "operation-employee-schedule-denied-001",
    plannedStart: "09:00",
  }, importedEmployeeCookie);
  assert.equal(deniedEmployeeScheduleEdit.response.status, 403);

  const importedSupervisorLogin = await api("/api/auth/login", "POST", {
    identifier: "IMPORT-002",
    password: "2026-OWT-IMPORT-002",
  });
  assert.equal(importedSupervisorLogin.response.status, 200, JSON.stringify(importedSupervisorLogin.data));
  const importedSupervisorCookieHeader = importedSupervisorLogin.response.headers.get("set-cookie");
  assert.ok(importedSupervisorCookieHeader);
  const importedSupervisorCookie = importedSupervisorCookieHeader.split(";")[0];
  const startPauseBody = {
    operationId: "operation-imported-supervisor-start-pause-001",
    slot: "pause_matin",
  };
  const startedPause = await api("/api/shift/start-pause", "POST", startPauseBody, importedSupervisorCookie);
  assert.equal(startedPause.response.status, 200, JSON.stringify(startedPause.data));
  assert.equal(startedPause.data.shiftState.serviceStatus, "paused");
  assert.equal(startedPause.data.shiftState.activeTimer.type, "pause");
  assert.equal(startedPause.data.shiftState.activeTimer.allowedDurationMinutes, 20);
  const startedPauseReplay = await api("/api/shift/start-pause", "POST", startPauseBody, importedSupervisorCookie);
  assert.equal(startedPauseReplay.response.status, 200, JSON.stringify(startedPauseReplay.data));
  assert.equal(startedPauseReplay.data.replayed, true);
  const absentDuringPause = await api("/api/shift/transition", "POST", {
    operationId: "operation-imported-supervisor-absent-during-pause-001",
    status: "absent",
  }, importedSupervisorCookie);
  assert.equal(absentDuringPause.response.status, 409);
  assert.equal(absentDuringPause.data.error, "ACTIVE_TIMER_MUST_COMPLETE_FIRST");
  const completePauseBody = { operationId: "operation-imported-supervisor-complete-pause-001" };
  const completedPause = await api("/api/shift/complete", "POST", completePauseBody, importedSupervisorCookie);
  assert.equal(completedPause.response.status, 200, JSON.stringify(completedPause.data));
  assert.equal(completedPause.data.activity.type, "pause");
  assert.equal(completedPause.data.activity.status, "termine");
  assert.equal(completedPause.data.qualityRecord, null);
  assert.equal(completedPause.data.shiftState.activeTimer, null);
  const completedPauseReplay = await api("/api/shift/complete", "POST", completePauseBody, importedSupervisorCookie);
  assert.equal(completedPauseReplay.response.status, 200, JSON.stringify(completedPauseReplay.data));
  assert.equal(completedPauseReplay.data.replayed, true);

  const importedManagerLogin = await api("/api/auth/login", "POST", {
    identifier: "IMPORT-003",
    password: "2026-OWT-IMPORT-003",
  });
  assert.equal(importedManagerLogin.response.status, 200, JSON.stringify(importedManagerLogin.data));
  const importedManagerCookieHeader = importedManagerLogin.response.headers.get("set-cookie");
  assert.ok(importedManagerCookieHeader);
  const importedManagerCookie = importedManagerCookieHeader.split(";")[0];
  const startOutingBody = {
    operationId: "operation-imported-manager-start-outing-001",
    reason: "sortie_medecin",
  };
  const startedOuting = await api("/api/shift/start-outing", "POST", startOutingBody, importedManagerCookie);
  assert.equal(startedOuting.response.status, 200, JSON.stringify(startedOuting.data));
  assert.equal(startedOuting.data.shiftState.serviceStatus, "in_outing");
  assert.equal(startedOuting.data.shiftState.activeTimer.type, "sortie");
  assert.equal(startedOuting.data.shiftState.activeTimer.authorizationStatus, "en_attente");
  const startedOutingReplay = await api("/api/shift/start-outing", "POST", startOutingBody, importedManagerCookie);
  assert.equal(startedOutingReplay.response.status, 200, JSON.stringify(startedOutingReplay.data));
  assert.equal(startedOutingReplay.data.replayed, true);
  const absentDuringOuting = await api("/api/shift/transition", "POST", {
    operationId: "operation-imported-manager-absent-during-outing-001",
    status: "absent",
  }, importedManagerCookie);
  assert.equal(absentDuringOuting.response.status, 409);
  assert.equal(absentDuringOuting.data.error, "ACTIVE_TIMER_MUST_COMPLETE_FIRST");
  const completeOutingBody = { operationId: "operation-imported-manager-complete-outing-001" };
  const completedOuting = await api("/api/shift/complete", "POST", completeOutingBody, importedManagerCookie);
  assert.equal(completedOuting.response.status, 200, JSON.stringify(completedOuting.data));
  assert.equal(completedOuting.data.activity.type, "sortie");
  assert.equal(completedOuting.data.activity.authorizationStatus, "en_attente");
  assert.equal(completedOuting.data.shiftState.activeTimer, null);
  const completedOutingReplay = await api("/api/shift/complete", "POST", completeOutingBody, importedManagerCookie);
  assert.equal(completedOutingReplay.response.status, 200, JSON.stringify(completedOutingReplay.data));
  assert.equal(completedOutingReplay.data.replayed, true);

  console.log("Local D1 migration integration checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
