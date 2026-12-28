import assert from "node:assert/strict";
import test from "node:test";
import {
  validateLocalMigrationBackup,
  type LocalMigrationBackupV1,
} from "../src/services/localMigrationBackup";

function makeBackup(adminConfig: unknown): LocalMigrationBackupV1 {
  const entries: Record<string, unknown> = {
    owtrackers_accounts_v2: [{
      id: "local-admin",
      username: "admin",
      fullName: "Primary Admin",
      role: "admin",
      isPrimaryAdmin: true,
    }],
  };
  if (adminConfig !== undefined) entries.owtrackers_admin_config_v1 = adminConfig;
  return {
    format: "owtrackers-local-backup",
    version: 1,
    app: "OWTrackers",
    createdAt: "2026-12-28T10:00:00.000Z",
    sourceOrigin: "https://legacy.example.test",
    entries,
    summary: { keyCount: Object.keys(entries).length, recordCount: 1, jsonBytes: 100 },
  };
}

test("validates the legacy admin configuration sentinel", () => {
  const report = validateLocalMigrationBackup(makeBackup({
    lunchBreakMinutes: 45,
  }));
  assert.equal(report.valid, true);
  assert.ok(!report.issues.some((issue) => issue.code === "INVALID_ADMIN_CONFIG"));
});

test("rejects an admin configuration that the legacy getter would replace with defaults", () => {
  const report = validateLocalMigrationBackup(makeBackup({
    morningBreakMinutes: 20,
  }));
  assert.equal(report.valid, false);
  assert.ok(report.issues.some((issue) => issue.code === "INVALID_ADMIN_CONFIG"));
});

test("an absent admin configuration remains a valid default-backed state", () => {
  const report = validateLocalMigrationBackup(makeBackup(undefined));
  assert.equal(report.valid, true);
});

test("accepts schedules keyed by userId without requiring a synthetic id", () => {
  const backup = makeBackup(undefined);
  backup.entries.owtrackers_schedules_v2 = [
    { userId: "employee-1", plannedStart: "08:00", plannedEnd: "17:00" },
  ];
  backup.summary.keyCount = Object.keys(backup.entries).length;
  const report = validateLocalMigrationBackup(backup);
  assert.equal(report.valid, true);
  assert.ok(!report.issues.some((issue) => issue.code === "MISSING_ID"));
});

test("rejects schedules without a userId or with duplicate user ownership", () => {
  const missingOwner = makeBackup(undefined);
  missingOwner.entries.owtrackers_schedules_v2 = [{ plannedStart: "08:00" }];
  missingOwner.summary.keyCount = Object.keys(missingOwner.entries).length;
  const missingReport = validateLocalMigrationBackup(missingOwner);
  assert.equal(missingReport.valid, false);
  assert.ok(missingReport.issues.some((issue) => issue.code === "SCHEDULE_USER_ID_REQUIRED"));

  const duplicateOwner = makeBackup(undefined);
  duplicateOwner.entries.owtrackers_schedules_v2 = [
    { userId: "employee-1", plannedStart: "08:00" },
    { userId: "employee-1", plannedStart: "09:00" },
  ];
  duplicateOwner.summary.keyCount = Object.keys(duplicateOwner.entries).length;
  const duplicateReport = validateLocalMigrationBackup(duplicateOwner);
  assert.equal(duplicateReport.valid, false);
  assert.ok(duplicateReport.issues.some((issue) => issue.code === "DUPLICATE_SCHEDULE_USER"));
});
