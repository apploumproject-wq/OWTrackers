import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGlobalDataMutationStatements,
  type DataMutationStatement,
  type ExistingDataMutationRecord,
} from "../cloudflare/worker/data-mutations";

const now = "2026-12-24T12:00:00.000Z";
const previous = "2026-12-24T11:00:00.000Z";
const admin = { id: "admin-1", role: "admin" as const };
const manager = { id: "manager-1", role: "manager" as const };
const employee = { id: "employee-1", role: "employee" as const };
const companyPayload = (id: string, name: string) => ({
  id, name, archived: false, createdAt: now,
});

function fakeDb() {
  const captured: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      const statement: DataMutationStatement = {
        bind(...values: unknown[]) {
          captured.push({ sql, values });
          return statement;
        },
        async first<T>() { return null as T | null; },
        async all<T>() { return { results: [] as T[] }; },
        async run() { return { success: true, meta: { changes: 1 } }; },
      };
      return statement;
    },
  };
  return { db, captured };
}

function existing(payload: Record<string, unknown>, updatedAt = previous): ExistingDataMutationRecord {
  return { payload: JSON.stringify(payload), updated_at: updatedAt, owner_user_id: null };
}

test("creates a global record with a migration guard, changes assertion and server audit", () => {
  const { db, captured } = fakeDb();
  const result = buildGlobalDataMutationStatements(db, admin, [{
    operation: "create", collection: "companies", recordId: "company-1",
    payload: companyPayload("company-1", "Company One"),
  }], new Map([["companies:company-1", null]]), now, ["aud-1"]);

  assert.equal(result.statements.length, 3);
  assert.match(captured[0].sql, /^INSERT INTO app_records/);
  assert.match(captured[0].sql, /NOT EXISTS \(SELECT 1 FROM migration_batches/);
  assert.equal(captured[0].values[0], "companies");
  assert.equal(captured[0].values[1], "company-1");
  assert.match(captured[1].sql, /changes\(\) = 0/);
  assert.match(captured[1].sql, /is_primary_admin = 1/);
  assert.match(captured[2].sql, /^INSERT INTO audit_logs/);
  assert.equal(captured[2].values[2], "data.create");
  assert.equal(result.results[0].updatedAt, now);
});

test("updates require the exact expected version and preserve server ownership", () => {
  const { db, captured } = fakeDb();
  const result = buildGlobalDataMutationStatements(db, manager, [{
    operation: "update", collection: "companies", recordId: "company-1",
    payload: companyPayload("company-1", "Renamed"), expectedUpdatedAt: previous,
  }], new Map([["companies:company-1", existing(companyPayload("company-1", "Old"))]]), now, ["aud-2"]);

  assert.equal(result.statements.length, 3);
  assert.match(captured[0].sql, /^UPDATE app_records/);
  assert.match(captured[0].sql, /updated_at = \?/);
  assert.equal(captured[0].values[0], JSON.stringify(companyPayload("company-1", "Renamed")));
  assert.equal(captured[0].values[5], previous);
  assert.match(captured[1].sql, /changes\(\) = 0/);
  assert.equal(captured[2].values[2], "data.update");
  assert.equal(captured[2].values[5], JSON.stringify(companyPayload("company-1", "Old")));
});

test("deletes require the expected version and audit the exact prior payload", () => {
  const { db, captured } = fakeDb();
  const result = buildGlobalDataMutationStatements(db, admin, [{
    operation: "delete", collection: "companies", recordId: "company-1",
    expectedUpdatedAt: previous,
  }], new Map([["companies:company-1", existing(companyPayload("company-1", "Old"))]]), now, ["aud-3"]);

  assert.equal(result.statements.length, 3);
  assert.match(captured[0].sql, /^DELETE FROM app_records/);
  assert.match(captured[0].sql, /NOT EXISTS \(SELECT 1 FROM migration_batches/);
  assert.match(captured[1].sql, /changes\(\) = 0/);
  assert.equal(captured[2].values[2], "data.delete");
  assert.equal(captured[2].values[5], JSON.stringify(companyPayload("company-1", "Old")));
  assert.equal(captured[2].values[6], null);
  assert.equal(result.results[0].updatedAt, null);
});

test("manager cannot mutate global admin configuration", () => {
  const { db } = fakeDb();
  assert.throws(() => buildGlobalDataMutationStatements(db, manager, [{
    operation: "update", collection: "admin_config", recordId: "__global__",
    payload: { id: "__global__", lunchBreakMinutes: 60, morningBreakMinutes: 15, afternoonBreakMinutes: 15, lateToleranceMinutes: 5 }, expectedUpdatedAt: previous,
  }], new Map([["admin_config:__global__", existing({ id: "__global__", lunchBreakMinutes: 60, morningBreakMinutes: 15, afternoonBreakMinutes: 15, lateToleranceMinutes: 5 })]]), now, ["aud-4"]),
  /FORBIDDEN_ADMIN_CONFIG_MUTATION/);
});

test("employee and supervisor roles cannot use the global mutation endpoint", () => {
  const { db } = fakeDb();
  const operation = [{ operation: "create" as const, collection: "companies" as const, recordId: "company-1", payload: { id: "company-1" } }];
  assert.throws(() => buildGlobalDataMutationStatements(db, employee, operation, new Map([["companies:company-1", null]]), now, ["aud-5"]), /FORBIDDEN_DATA_MUTATION/);
  assert.throws(() => buildGlobalDataMutationStatements(db, { id: "supervisor-1", role: "supervisor" }, operation, new Map([["companies:company-1", null]]), now, ["aud-6"]), /FORBIDDEN_DATA_MUTATION/);
});

test("rejects stale versions, owned rows, duplicate targets and mismatched payload IDs", () => {
  const { db } = fakeDb();
  const op = { operation: "update" as const, collection: "companies" as const, recordId: "company-1", payload: companyPayload("company-1", "Updated"), expectedUpdatedAt: previous };
  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [op], new Map([["companies:company-1", existing(companyPayload("company-1", "Old"), now)]]), now, ["aud-7"]), /DATA_RECORD_VERSION_CONFLICT/);
  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [op], new Map([["companies:company-1", { ...existing(companyPayload("company-1", "Old")), owner_user_id: "employee-1" }]]), now, ["aud-8"]), /DATA_RECORD_OWNER_MISMATCH/);
  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [op, op], new Map([["companies:company-1", existing({ id: "company-1" })]]), now, ["aud-9", "aud-10"]), /DUPLICATE_MUTATION_TARGET/);
  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [{ ...op, payload: { id: "different" } }], new Map([["companies:company-1", existing({ id: "company-1" })]]), now, ["aud-11"]), /INVALID_MUTATION_RECORD_ID/);
});

test("rejects unsupported collections and malformed mutation timestamps", () => {
  const { db } = fakeDb();
  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [{
    operation: "create", collection: "audit_logs" as never, recordId: "audit-1", payload: { id: "audit-1" },
  }], new Map(), now, ["aud-12"]), /UNSUPPORTED_DATA_COLLECTION/);
  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [{
    operation: "create", collection: "companies", recordId: "company-1", payload: { id: "company-1" },
  }], new Map([["companies:company-1", null]]), "now", ["aud-13"]), /INVALID_MUTATION_TIMESTAMP/);
});

test("rejects malformed collection payloads and non-canonical admin config IDs", () => {
  const { db } = fakeDb();
  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [{
    operation: "create", collection: "companies", recordId: "company-1",
    payload: { ...companyPayload("company-1", "Company"), archived: "false" },
  }], new Map([["companies:company-1", null]]), now, ["aud-14"]), /INVALID_COLLECTION_PAYLOAD/);

  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [{
    operation: "create", collection: "reference_times", recordId: "ref-1",
    payload: { id: "ref-1", companyId: "company-1", taskId: "task-1", referenceMinutes: 0 },
  }], new Map([["reference_times:ref-1", null]]), now, ["aud-15"]), /INVALID_COLLECTION_PAYLOAD/);

  const config = {
    id: "__global__", lunchBreakMinutes: 60, morningBreakMinutes: 20,
    afternoonBreakMinutes: 20, lateToleranceMinutes: 5,
  };
  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [{
    operation: "create", collection: "admin_config", recordId: "global",
    payload: { ...config, id: "global" },
  }], new Map([["admin_config:global", null]]), now, ["aud-16"]), /INVALID_ADMIN_CONFIG_ID/);

  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [{
    operation: "create", collection: "admin_config", recordId: "__global__",
    payload: { ...config, lunchBreakMinutes: 500 },
  }], new Map([["admin_config:__global__", null]]), now, ["aud-17"]), /INVALID_COLLECTION_PAYLOAD/);
});

test("accepts valid payloads for every supported global collection", () => {
  const { db } = fakeDb();
  const operations = [
    { operation: "create" as const, collection: "companies" as const, recordId: "company-1", payload: companyPayload("company-1", "Company") },
    { operation: "create" as const, collection: "tasks" as const, recordId: "task-1", payload: { id: "task-1", name: "Task", archived: false, createdAt: now } },
    { operation: "create" as const, collection: "company_task_map" as const, recordId: "company-1", payload: { id: "company-1", taskIds: ["task-1"] } },
    { operation: "create" as const, collection: "teams" as const, recordId: "team-1", payload: { id: "team-1", name: "Team", site: "Site", supervisorId: "supervisor-1", supervisorName: "Supervisor", defaultCompanyId: "company-1", productivityRate: 80, qualityScore: 95 } },
    { operation: "create" as const, collection: "reference_times" as const, recordId: "ref-1", payload: { id: "ref-1", companyId: "company-1", taskId: "task-1", referenceMinutes: 8 } },
    { operation: "create" as const, collection: "objectives" as const, recordId: "objective-1", payload: { id: "objective-1", scopeType: "employee", scopeId: "employee-1", companyId: "all", taskId: "all", period: "jour", targetDossiers: 10 } },
    { operation: "create" as const, collection: "quality_criteria" as const, recordId: "criterion-1", payload: { id: "criterion-1", label: "Quality", active: true } },
    { operation: "create" as const, collection: "admin_config" as const, recordId: "__global__", payload: { id: "__global__", lunchBreakMinutes: 60, morningBreakMinutes: 20, afternoonBreakMinutes: 20, lateToleranceMinutes: 5 } },
    { operation: "create" as const, collection: "form_templates" as const, recordId: "template-1", payload: { id: "template-1", name: "Template", description: "", isPredefined: false, fields: [{ id: "field-1", label: "Short text", type: "short_text", required: true, order: 0, active: true }], createdAt: now, updatedAt: now, createdByName: "Admin" } },
    { operation: "create" as const, collection: "projects" as const, recordId: "project-1", payload: {
      id: "project-1", name: "Project", code: "PRJ-001", description: "", active: true,
      assignedTeamIds: [], addedEmployeeIds: [], excludedEmployeeIds: [],
      currentFormVersionId: "form-1", currentFormVersionNumber: 1,
      formVersions: [{ id: "form-1", projectId: "project-1", versionNumber: 1, fields: [{ id: "field-1", label: "Short text", type: "short_text", required: true, order: 0, active: true }], publishedAt: now, publishedById: "admin-1", publishedByName: "Admin" }],
      createdAt: now, createdByName: "Admin", updatedAt: now, companies: [], tasks: [],
    } },
  ];
  const existingRecords = new Map(operations.map((operation) => [
    operation.collection + ":" + operation.recordId,
    null,
  ]));
  const result = buildGlobalDataMutationStatements(
    db, admin, operations, existingRecords, now, operations.map((_, index) => "aud-valid-" + index),
  );
  assert.equal(result.results.length, 10);
});

test("rejects unsupported form field types and mismatched current project form versions", () => {
  const { db } = fakeDb();
  const template = {
    id: "template-2", name: "Template", description: "", isPredefined: false,
    fields: [{ id: "field-1", label: "Bad type", type: "text", required: true, order: 0, active: true }],
    createdAt: now, updatedAt: now, createdByName: "Admin",
  };
  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [{
    operation: "create", collection: "form_templates", recordId: "template-2", payload: template,
  }], new Map([["form_templates:template-2", null]]), now, ["aud-invalid-field"]), /INVALID_COLLECTION_PAYLOAD/);

  const project = {
    id: "project-2", name: "Project", code: "PRJ-002", description: "", active: true,
    assignedTeamIds: [], addedEmployeeIds: [], excludedEmployeeIds: [],
    currentFormVersionId: "missing-version", currentFormVersionNumber: 1,
    formVersions: [{ id: "form-2", projectId: "project-2", versionNumber: 1, fields: [], publishedAt: now, publishedById: "admin-1", publishedByName: "Admin" }],
    createdAt: now, createdByName: "Admin", updatedAt: now,
  };
  assert.throws(() => buildGlobalDataMutationStatements(db, admin, [{
    operation: "create", collection: "projects", recordId: "project-2", payload: project,
  }], new Map([["projects:project-2", null]]), now, ["aud-invalid-version"]), /INVALID_COLLECTION_PAYLOAD/);
});

test("embeds D1 reference guards in team, company-task, reference-time, objective and project writes", () => {
  const { db, captured } = fakeDb();
  const project = {
    id: "project-rel", name: "Project", code: "PRJ-REL", description: "", active: true,
    assignedTeamIds: ["team-rel"], addedEmployeeIds: ["employee-1"], excludedEmployeeIds: [],
    currentFormVersionId: "form-rel", currentFormVersionNumber: 1,
    formVersions: [{ id: "form-rel", projectId: "project-rel", versionNumber: 1, fields: [], publishedAt: now, publishedById: "admin-1", publishedByName: "Admin" }],
    createdAt: now, createdByName: "Admin", updatedAt: now,
  };
  const operations = [
    { operation: "create" as const, collection: "company_task_map" as const, recordId: "company-1", payload: { id: "company-1", taskIds: ["task-1"] } },
    { operation: "create" as const, collection: "teams" as const, recordId: "team-rel", payload: { id: "team-rel", name: "Team", site: "", supervisorId: "employee-1", supervisorName: "Employee", defaultCompanyId: "company-1", productivityRate: 80, qualityScore: 90 } },
    { operation: "create" as const, collection: "reference_times" as const, recordId: "ref-rel", payload: { id: "ref-rel", companyId: "company-1", taskId: "task-1", referenceMinutes: 10 } },
    { operation: "create" as const, collection: "objectives" as const, recordId: "objective-rel", payload: { id: "objective-rel", scopeType: "team", scopeId: "team-rel", companyId: "all", taskId: "all", period: "jour", targetDossiers: 10 } },
    { operation: "create" as const, collection: "projects" as const, recordId: "project-rel", payload: project },
  ];
  const existingRecords = new Map(operations.map((operation) => [
    operation.collection + ":" + operation.recordId, null,
  ]));
  buildGlobalDataMutationStatements(
    db, admin, operations, existingRecords, now, operations.map((_, index) => "aud-rel-" + index),
  );
  assert.match(captured[0].sql, /json_each\(\?\)/);
  assert.match(captured[0].sql, /collection = 'companies'/);
  assert.match(captured[3].sql, /FROM users u WHERE u.id = \?/);
  assert.match(captured[3].sql, /collection = 'companies'/);
  assert.match(captured[6].sql, /collection = 'companies'/);
  assert.match(captured[6].sql, /collection = 'tasks'/);
  assert.ok(captured[9].sql.includes("= 'team'"));
  assert.match(captured[9].sql, /collection = 'teams'/);
  assert.match(captured[12].sql, /json_each\(\?\)/);
  assert.match(captured[12].sql, /FROM users u WHERE u.id = requested.value/);
});

test("deletion of referenced companies, tasks and teams includes a blocking relationship guard", () => {
  const { db, captured } = fakeDb();
  const records = [
    ["companies", "company-1"],
    ["tasks", "task-1"],
    ["teams", "team-1"],
  ] as const;
  const operations = records.map(([collection, recordId]) => ({
    operation: "delete" as const,
    collection,
    recordId,
    expectedUpdatedAt: previous,
  }));
  const existingRecords = new Map(operations.map((operation) => [
    operation.collection + ":" + operation.recordId,
    existing({ id: operation.recordId }),
  ]));
  buildGlobalDataMutationStatements(
    db, admin, operations, existingRecords, now, ["aud-del-1", "aud-del-2", "aud-del-3"],
  );
  assert.match(captured[0].sql, /company_task_map/);
  assert.match(captured[0].sql, /reference_times/);
  assert.match(captured[3].sql, /json_each/);
  assert.match(captured[6].sql, /assignedTeamIds/);
  assert.match(captured[6].sql, /profile_json/);
});

test("advances updatedAt by at least one millisecond when the clock has not advanced", () => {
  const { db, captured } = fakeDb();
  const payload = companyPayload("company-1", "Company One");
  const result = buildGlobalDataMutationStatements(db, admin, [{
    operation: "update",
    collection: "companies",
    recordId: "company-1",
    expectedUpdatedAt: now,
    payload: { ...payload, name: "Updated Company" },
  }], new Map([["companies:company-1", existing(payload, now)]]), now, ["aud-version-1"]);
  const expectedNext = new Date(Date.parse(now) + 1).toISOString();
  assert.equal(result.results[0].updatedAt, expectedNext);
  assert.equal(captured[0].values[1], expectedNext);
});
