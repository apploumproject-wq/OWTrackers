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
