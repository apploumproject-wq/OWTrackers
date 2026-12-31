import assert from "node:assert/strict";
import test from "node:test";
import { BASE_ROLE_PERMISSIONS, CONFIGURABLE_SUPERVISOR_PERMISSIONS } from "../src/core/permissions";
import {
  reconcileMigrationBackup,
  type ReconciliationDataSource,
} from "../src/services/cloudflareReconciliationService";
import type { LocalMigrationBackupV1 } from "../src/services/localMigrationBackup";
import { readLocalDataSnapshot } from "../src/services/localDataSnapshot";

const collections = [
  "admin_config", "schedules", "outing_requests", "companies", "tasks",
  "company_task_map", "teams", "reference_times", "objectives", "quality_criteria",
  "quality_records", "correction_requests", "legacy_audit_logs", "projects",
  "form_templates", "leaves", "planning_manual_rows", "planning_day_counts",
  "shift_states", "activities",
];

const localAdmin = {
  id: "local-admin",
  username: "admin",
  email: "admin@example.test",
  fullName: "Primary Admin",
  role: "admin",
  accountStatus: "actif",
  isPrimaryAdmin: true,
  teamId: "",
  supervisorId: "",
  restDays: [],
};

const cloudAdmin = { ...localAdmin, id: "cloud-admin" };
const defaultLocalData = readLocalDataSnapshot({ length: 0, getItem: () => null, key: () => null });

function backup(entries: Record<string, unknown> = {}): LocalMigrationBackupV1 {
  return {
    format: "owtrackers-local-backup",
    version: 1,
    app: "OWTrackers",
    createdAt: "2026-12-28T10:00:00.000Z",
    sourceOrigin: "https://legacy.example.test",
    entries: {
      owtrackers_accounts_v2: [localAdmin],
      ...entries,
    },
    summary: { keyCount: 1, recordCount: 1, jsonBytes: 100 },
  };
}

function source(overrides: Partial<ReconciliationDataSource> = {}): ReconciliationDataSource {
  return {
    async getBootstrap() {
      return {
        schemaVersion: 1,
        actor: { id: "cloud-admin", fullName: "Primary Admin", role: "admin" },
        permissions: [],
        canAccessPlanning: true,
        users: [cloudAdmin],
        data: defaultLocalData,
        counts: {},
      } as unknown as Awaited<ReturnType<ReconciliationDataSource["getBootstrap"]>>;
    },
    async getUsers() {
      return [cloudAdmin] as unknown as Awaited<ReturnType<ReconciliationDataSource["getUsers"]>>;
    },
    async getSupervisorPermissions() {
      return {
        allowedOptions: [...CONFIGURABLE_SUPERVISOR_PERMISSIONS],
        enabled: BASE_ROLE_PERMISSIONS.supervisor.filter((permission) =>
          CONFIGURABLE_SUPERVISOR_PERMISSIONS.includes(permission)
        ),
      };
    },
    async getPlanningAccess() {
      return [];
    },
    ...overrides,
  };
}

test("reconciles a local backup with Cloudflare using read-only data sources", async () => {
  const input = backup();
  const before = JSON.stringify(input.entries);
  const result = await reconcileMigrationBackup(input, { "local-admin": "cloud-admin" }, source());

  assert.equal(result.status, "matched");
  assert.equal(result.complete, true);
  assert.equal(result.data.totals.matched, collections.length);
  assert.equal(result.accounts.accounts.matched, 1);
  assert.deepEqual(result.accessIssues, []);
  assert.deepEqual(result.planningIssues, []);
  assert.equal(JSON.stringify(input.entries), before);
});

test("reports business-data differences without exposing record payloads", async () => {
  const result = await reconcileMigrationBackup(
    backup({
      owtrackers_companies_v1: [{ id: "local-company", name: "Local company" }],
    }),
    { "local-admin": "cloud-admin" },
    source({
      async getBootstrap() {
        return {
          schemaVersion: 1,
          actor: { id: "cloud-admin", fullName: "Primary Admin", role: "admin" },
          permissions: [],
          canAccessPlanning: true,
          users: [cloudAdmin],
          data: {
            ...defaultLocalData,
            companies: [{ id: "cloud-company", name: "Cloud company" }],
          },
          counts: {},
        } as unknown as Awaited<ReturnType<ReconciliationDataSource["getBootstrap"]>>;
      },
    }),
  );
  assert.equal(result.status, "different");
  assert.equal(result.data.collections.find((item) => item.collection === "companies")?.status, "different");
  assert.deepEqual(result.data.collections.find((item) => item.collection === "companies")?.missingRemoteIds, ["local-company"]);
  assert.deepEqual(result.data.collections.find((item) => item.collection === "companies")?.missingLocalIds, ["cloud-company"]);
});

test("unmapped local planning access prevents a complete reconciliation", async () => {
  const input = backup({
    owtrackers_accounts_v2: [
      localAdmin,
      { ...localAdmin, id: "local-employee", username: "employee", role: "employee", isPrimaryAdmin: false },
    ],
    owtrackers_planning_access_users_v1: ["local-employee"],
  });
  const result = await reconcileMigrationBackup(input, { "local-admin": "cloud-admin" }, source());
  assert.equal(result.status, "incomplete");
  assert.equal(result.complete, false);
  assert.ok(result.accessIssues.some((issue) => issue.code === "LOCAL_PLANNING_ACCESS_USER_UNMAPPED"));
  assert.ok(result.accounts.issues.some((issue) => issue.code === "ACCOUNT_ID_UNMAPPED"));
});
