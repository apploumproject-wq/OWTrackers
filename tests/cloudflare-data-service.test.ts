import assert from "node:assert/strict";
import test from "node:test";
import { cloudflareDataService, CloudflareDataError } from "../src/services/cloudflareDataService";

const originalFetch = globalThis.fetch;

function validPayload() {
  return {
    schemaVersion: 1,
    actor: { id: "admin-1", fullName: "Admin", role: "admin", isPrimaryAdmin: true },
    permissions: ["view:management_dashboard"],
    canAccessPlanning: true,
    users: [],
    data: { companies: [{ id: "company-1" }] },
    counts: { companies: 1 },
  };
}

test("bootstrap client reads a valid response without a local persistence dependency", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify(validPayload()), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    const result = await cloudflareDataService.getBootstrap();
    assert.equal(result.schemaVersion, 1);
    assert.equal(result.actor.id, "admin-1");
    assert.equal(result.data.companies.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bootstrap client rejects malformed successful responses", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ schemaVersion: 2 }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.getBootstrap(),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_bootstrap_response",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bootstrap client maps expired sessions to an explicit authentication error", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "authentication_required" }), {
    status: 401,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.getBootstrap(),
      (error: unknown) => error instanceof CloudflareDataError &&
        error.status === 401 && error.message.includes("Session expirée"),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("bootstrap client verifies collection counts and stable account IDs", async () => {
  const payload = validPayload();
  payload.users = [{ fullName: "Missing ID" }] as never[];
  payload.data.companies.push({ id: "company-2" });
  globalThis.fetch = (async () => new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.getBootstrap(),
      (error: unknown) => error instanceof CloudflareDataError &&
        error.code === "invalid_bootstrap_response" && error.status === 502,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bootstrap client rejects counts that do not match returned collection rows", async () => {
  const payload = validPayload();
  payload.counts.companies = 99;
  globalThis.fetch = (async () => new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.getBootstrap(),
      (error: unknown) => error instanceof CloudflareDataError &&
        error.code === "invalid_bootstrap_response",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bootstrap client uses same-origin credentials and disables caching", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(JSON.stringify(validPayload()), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    await cloudflareDataService.getBootstrap();
    assert.equal(requestUrl, "/api/data/bootstrap");
    assert.equal(requestInit?.method, "GET");
    assert.equal(requestInit?.credentials, "same-origin");
    assert.equal(requestInit?.cache, "no-store");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mutation client posts same-origin operations and validates returned versions", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(JSON.stringify({
      results: [{
        operation: "create",
        collection: "companies",
        recordId: "company-2",
        updatedAt: "2026-12-24T12:00:00.000Z",
      }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const operations = [{
      operation: "create" as const,
      collection: "companies",
      recordId: "company-2",
      payload: { id: "company-2", name: "Company Two" },
    }];
    const operationId = "operation-client-test-0001";
    const result = await cloudflareDataService.mutate(operationId, operations);
    assert.equal(requestUrl, "/api/data/mutations");
    assert.equal(requestInit?.method, "POST");
    assert.equal(requestInit?.credentials, "same-origin");
    assert.equal(requestInit?.cache, "no-store");
    assert.equal(new Headers(requestInit?.headers).get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(String(requestInit?.body)), { operationId, operations });
    assert.equal(result[0].updatedAt, "2026-12-24T12:00:00.000Z");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mutation client maps version conflicts to a reload instruction", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "data_record_version_conflict" }), {
    status: 409,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.mutate("operation-conflict-test-0001", [{
        operation: "update",
        collection: "companies",
        recordId: "company-1",
        payload: { id: "company-1", name: "Changed" },
        expectedUpdatedAt: "2026-12-24T11:00:00.000Z",
      }]),
      (error: unknown) => error instanceof CloudflareDataError &&
        error.status === 409 && error.code === "data_record_version_conflict" &&
        error.message.includes("modifiée ailleurs"),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mutation client rejects malformed results and empty batches", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ results: [] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.mutate("operation-invalid-response-0001", [{
        operation: "create",
        collection: "companies",
        recordId: "company-1",
        payload: { id: "company-1" },
      }]),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_mutation_response",
    );
    await assert.rejects(
      cloudflareDataService.mutate("operation-empty-batch-0001", []),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_mutation_batch",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Excel import client splits large files into idempotent ten-row requests", async () => {
  const requests: Array<{ url: string; init?: RequestInit; body: any }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ url: String(input), init, body });
    const createdAccounts = body.rows.map((row: any, index: number) => ({
      id: `user-${requests.length}-${index}`,
      fullName: row.fullName,
      matricule: row.matricule,
      role: "employee",
      roleLabel: "Employé",
      assignedProjects: ["PRJ-001 — Project One"],
      provisionalPassword: `2026-OWT-${row.matricule}`,
    }));
    return new Response(JSON.stringify({
      createdAccounts,
      rejectedItems: [],
      createdCount: createdAccounts.length,
      rejectedCount: 0,
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      rowNumber: index + 2,
      fullName: `Employee ${index + 1}`,
      matricule: `EMP-${String(index + 1).padStart(3, "0")}`,
      role: "employee" as const,
      projectIds: ["project-1"],
    }));
    const result = await cloudflareDataService.importUsers("operation-excel-client-0001", rows);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map((request) => request.url), ["/api/users/import", "/api/users/import"]);
    assert.deepEqual(requests.map((request) => request.body.rows.length), [10, 2]);
    assert.equal(requests[0].body.operationId, "operation-excel-client-0001:excel:0");
    assert.equal(requests[1].body.operationId, "operation-excel-client-0001:excel:1");
    assert.ok(requests.every((request) => request.init?.credentials === "same-origin"));
    assert.equal(result.createdCount, 12);
    assert.equal(result.createdAccounts.length, 12);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Excel import client rejects invalid operation IDs and malformed responses", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({
    createdAccounts: [],
    rejectedItems: [],
    createdCount: 1,
    rejectedCount: 0,
  }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.importUsers("short", [{ fullName: "Employee", matricule: "EMP-001" }]),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_operation_id",
    );
    await assert.rejects(
      cloudflareDataService.importUsers("operation-excel-invalid-0001", [{ fullName: "Employee", matricule: "EMP-001" }]),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_excel_import_response",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("shift action client posts idempotent timer operations to their dedicated endpoints", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ shiftState: { serviceStatus: "paused" } }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const operationId = "operation-shift-client-0001";
    await cloudflareDataService.startPause(operationId, "pause_matin");
    await cloudflareDataService.updateActiveTimer("operation-shift-client-0002", {
      customResponses: { field: "value" },
    });
    await cloudflareDataService.completeActiveTimer("operation-shift-client-0003");
    assert.deepEqual(requests.map((request) => request.url), [
      "/api/shift/start-pause",
      "/api/shift/update-active",
      "/api/shift/complete",
    ]);
    assert.deepEqual(requests[0].body, { operationId, slot: "pause_matin" });
    assert.deepEqual(requests[1].body, {
      operationId: "operation-shift-client-0002",
      patch: { customResponses: { field: "value" } },
    });
    assert.deepEqual(requests[2].body, { operationId: "operation-shift-client-0003" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("leave, outing, quality and correction clients share the same idempotent action transport", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ request: { id: "record-1" } }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    await cloudflareDataService.createLeave("operation-leave-client-0001", {
      employeeId: "employee-1",
      startDate: "2026-12-25",
      endDate: "2026-12-25",
      startTime: "09:00",
      endTime: "12:00",
    });
    await cloudflareDataService.reviewQualityControl("operation-quality-client-0001", {
      qualityRecordId: "qc-1",
      status: "valide",
      criteriaResults: [],
    });
    await cloudflareDataService.createCorrectionRequest(
      "operation-correction-client-0001", "activity-1", "Correction required",
    );
    assert.deepEqual(requests.map((request) => request.url), [
      "/api/leaves",
      "/api/quality-controls/review",
      "/api/correction-requests",
    ]);
    assert.equal(requests[0].body.operationId, "operation-leave-client-0001");
    assert.equal(requests[1].body.qualityRecordId, "qc-1");
    assert.equal(requests[2].body.activityId, "activity-1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("generic action client rejects invalid operation IDs and malformed responses", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true }), {
    status: 200, headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.completeActiveTimer("short"),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_operation_id",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  globalThis.fetch = (async () => new Response(JSON.stringify([]), {
    status: 200, headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.completeActiveTimer("operation-invalid-action-response-0001"),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_action_response",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("planning client exposes manual row, day count and access mutations", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    await cloudflareDataService.saveEmployeeSchedule("operation-schedule-client-0001", {
      userId: "employee-1",
      plannedStart: "08:00",
      plannedEnd: "16:00",
      restDays: ["Samedi", "Dimanche"],
      isCustom: true,
    });
    await cloudflareDataService.savePlanningManualRow("operation-planning-row-client-0001", {
      weekStartYmd: "2026-12-21",
      dateYmd: "2026-12-22",
      slotIndex: 0,
      matricule: "EMP-001",
      employeeName: "Employee One",
      startTime: "09:00",
      endTime: "17:00",
      motif: "Remplacement",
      remplacant: "",
    });
    await cloudflareDataService.addPlanningDayRow("operation-planning-add-client-0001", "2026-12-22");
    await cloudflareDataService.deletePlanningManualRow("operation-planning-delete-client-0001", "2026-12-22", 10);
    await cloudflareDataService.setPlanningAccess("operation-planning-access-client-0001", "employee-1", true);
    assert.deepEqual(requests.map((request) => request.url), [
      "/api/schedules/save",
      "/api/planning/manual-row",
      "/api/planning/day-row/add",
      "/api/planning/manual-row/delete",
      "/api/planning/access",
    ]);
    assert.equal(requests[1].body.dateYmd, "2026-12-22");
    assert.equal(requests[3].body.slotIndex, 10);
    assert.equal(requests[4].body.authorized, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("supervisor permission client reads validated options and enabled permissions", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(JSON.stringify({
      allowedOptions: ["manage:employees", "manage:quality"],
      enabled: ["manage:quality"],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await cloudflareDataService.getSupervisorPermissions();
    assert.equal(requestUrl, "/api/access/supervisor-permissions");
    assert.equal(requestInit?.method, "GET");
    assert.deepEqual(result.enabled, ["manage:quality"]);
    assert.deepEqual(result.allowedOptions, ["manage:employees", "manage:quality"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("supervisor permission client sends a stable operation ID and validates the response", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(JSON.stringify({ ok: true, enabled: ["manage:quality"], replayed: true }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const operationId = "operation-supervisor-permissions-0001";
    const result = await cloudflareDataService.saveSupervisorPermissions(operationId, ["manage:quality"]);
    assert.equal(requestUrl, "/api/access/supervisor-permissions");
    assert.equal(requestInit?.method, "POST");
    assert.equal(requestInit?.credentials, "same-origin");
    assert.deepEqual(JSON.parse(String(requestInit?.body)), {
      operationId,
      permissions: ["manage:quality"],
    });
    assert.deepEqual(result.enabled, ["manage:quality"]);
    assert.equal(result.replayed, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("supervisor permission client rejects invalid operation IDs and duplicate permissions", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, enabled: [] }), {
    status: 200, headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.saveSupervisorPermissions("short", []),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_operation_id",
    );
    await assert.rejects(
      cloudflareDataService.saveSupervisorPermissions("operation-supervisor-duplicate-0001", ["manage:quality", "manage:quality"]),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_permissions",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("user management client reads and validates Cloudflare account records", async () => {
  let requestUrl = "";
  const user = {
    id: "employee-1", username: "employee.one", matricule: "EMP-001",
    fullName: "Employee One", role: "employee", isPrimaryAdmin: false,
    accountStatus: "actif",
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestUrl = String(input);
    return new Response(JSON.stringify({ users: [user] }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const result = await cloudflareDataService.getUsers();
    assert.equal(requestUrl, "/api/users");
    assert.equal(result[0].id, "employee-1");
    assert.equal(result[0].accountStatus, "actif");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("user management client sends idempotent create and update requests", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const user = {
    id: "employee-1", username: "employee.one", matricule: "EMP-001",
    fullName: "Employee One", role: "employee", isPrimaryAdmin: false,
    accountStatus: "actif",
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ user }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    await cloudflareDataService.createUser("operation-user-create-client-0001", {
      username: "employee.one",
      matricule: "EMP-001",
      fullName: "Employee One",
      password: "a-long-test-password",
      role: "employee",
      profile: { site: "Site A", plannedStart: "08:00", plannedEnd: "17:00" },
      assignedProjectIds: ["project-1"],
    });
    await cloudflareDataService.updateUser("operation-user-update-client-0001", {
      userId: "employee-1",
      fullName: "Employee One Updated",
      accountStatus: "desactive",
      profile: { site: "Site B" },
    });
    assert.deepEqual(requests.map((item) => item.url), ["/api/users", "/api/users/update"]);
    assert.equal(requests[0].body.operationId, "operation-user-create-client-0001");
    assert.equal(requests[0].body.fullName, "Employee One");
    assert.equal(requests[1].body.operationId, "operation-user-update-client-0001");
    assert.equal(requests[1].body.userId, "employee-1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("user management client rejects invalid IDs and malformed successful responses", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ user: { id: "missing-fields" } }), {
    status: 200, headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.createUser("short", {
        fullName: "Employee One", password: "a-long-test-password", role: "employee",
      }),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_operation_id",
    );
    await assert.rejects(
      cloudflareDataService.createUser("operation-user-create-invalid-0001", {
        fullName: "Employee One", password: "a-long-test-password", role: "employee",
      }),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_user_response",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("planning access client reads the complete active-user access list", async () => {
  let requestUrl = "";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    assert.equal(init?.method, "GET");
    assert.equal(init?.credentials, "same-origin");
    return new Response(JSON.stringify({ users: [
      { id: "manager-1", fullName: "Manager One", role: "manager", enabled: true },
      { id: "employee-1", fullName: "Employee One", role: "employee", enabled: false },
    ] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const users = await cloudflareDataService.getPlanningAccess();
    assert.equal(requestUrl, "/api/access/planning");
    assert.deepEqual(users.map((user) => [user.id, user.enabled]), [
      ["manager-1", true], ["employee-1", false],
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("planning access client rejects malformed rows and duplicate user IDs", async () => {
  for (const payload of [
    { users: [{ id: "employee-1", fullName: "Employee", role: "employee", enabled: "yes" }] },
    { users: [
      { id: "employee-1", fullName: "Employee", role: "employee", enabled: true },
      { id: "employee-1", fullName: "Employee Duplicate", role: "employee", enabled: false },
    ] },
  ]) {
    globalThis.fetch = (async () => new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
    try {
      await assert.rejects(
        cloudflareDataService.getPlanningAccess(),
        (error: unknown) => error instanceof CloudflareDataError &&
          error.code === "invalid_planning_access_response" && error.status === 502,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});


test("bootstrap client accepts record versions only for returned records", async () => {
  const payload = validPayload();
  payload.versions = { companies: { "company-1": "2026-12-31T08:00:00.000Z" } };
  globalThis.fetch = (async () => new Response(JSON.stringify(payload), {
    status: 200, headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    const result = await cloudflareDataService.getBootstrap();
    assert.equal(result.versions?.companies["company-1"], "2026-12-31T08:00:00.000Z");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bootstrap client rejects version metadata for unknown records or collections", async () => {
  const payload = validPayload();
  payload.versions = { companies: { "missing-company": "2026-12-31T08:00:00.000Z" } };
  globalThis.fetch = (async () => new Response(JSON.stringify(payload), {
    status: 200, headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.getBootstrap(),
      (error: unknown) => error instanceof CloudflareDataError && error.code === "invalid_bootstrap_response",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
