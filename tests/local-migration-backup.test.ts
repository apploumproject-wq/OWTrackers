import assert from "node:assert/strict";
import test from "node:test";
import {
  createLocalMigrationBackup,
  parseLocalMigrationBackup,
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

test("rejects a version 1 backup with missing static data sections", () => {
  const incomplete = makeBackup({ lunchBreakMinutes: 60 });
  assert.throws(
    () => parseLocalMigrationBackup(JSON.stringify(incomplete)),
    /Sauvegarde incomplète/,
  );
});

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


test("exports historical seeded defaults without writing to localStorage", () => {
  const values: Record<string, string> = {
    owtrackers_accounts_v2: JSON.stringify([{
      id: "local-admin",
      username: "admin",
      fullName: "Primary Admin",
      role: "admin",
      isPrimaryAdmin: true,
    }]),
  };
  const storage = {
    get length() { return Object.keys(values).length; },
    getItem(key: string) { return values[key] ?? null; },
    key(index: number) { return Object.keys(values).sort()[index] ?? null; },
  };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: storage, location: { origin: "https://legacy.example.test" } },
  });
  try {
    const backup = createLocalMigrationBackup();
    assert.equal((backup.entries.owtrackers_companies_v1 as unknown[]).length, 3);
    assert.equal((backup.entries.owtrackers_tasks_v1 as unknown[]).length, 5);
    assert.equal((backup.entries.owtrackers_ref_times_v1 as unknown[]).length, 15);
    assert.equal((backup.entries.owtrackers_qc_criteria_v1 as unknown[]).length, 5);
    assert.equal((backup.entries.owtrackers_form_templates_v1 as unknown[]).length, 4);
    assert.deepEqual(backup.entries.owtrackers_supervisor_perms_v1, [
      "manage:employees", "manage:schedules", "manage:quality",
      "view:objectives_stats", "approve:outings",
    ]);
    assert.deepEqual(backup.entries.owtrackers_admin_config_v1, {
      lunchBreakMinutes: 60,
      morningBreakMinutes: 20,
      afternoonBreakMinutes: 20,
      lateToleranceMinutes: 5,
    });
    assert.equal(backup.summary.recordCount, 42);
    assert.equal(backup.summary.recordCount, validateLocalMigrationBackup(backup).recordCount);
    assert.equal(storage.length, 1);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
