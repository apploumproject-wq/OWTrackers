import assert from "node:assert/strict";
import test from "node:test";
import {
  cloudflareMigrationService,
  CloudflareMigrationPreviewError,
} from "../src/services/cloudflareMigrationService";
import type { LocalMigrationBackupV1 } from "../src/services/localMigrationBackup";

const originalFetch = globalThis.fetch;

const backup: LocalMigrationBackupV1 = {
  format: "owtrackers-local-backup",
  version: 1,
  app: "OWTrackers",
  createdAt: "2026-12-24T10:00:00.000Z",
  sourceOrigin: "https://old.example.test",
  entries: { owtrackers_accounts_v2: [] },
  summary: { keyCount: 1, recordCount: 0, jsonBytes: 100 },
};

const validResponse = {
  previewOnly: true,
  writesPerformed: false,
  digest: "a".repeat(64),
  keyCount: 1,
  recordCount: 0,
  accountCount: 0,
  primaryAdminCount: 0,
  errors: [],
  valid: true,
  readyForImport: false,
  accountReconciliation: {
    safeToPrepare: false,
    requiresPrimaryAdminConfirmation: true,
    sourceAccountCount: 0,
    destinationAccountCount: 1,
    primaryAdminTargetId: "cloud-admin",
    items: [],
    errors: ["SOURCE_PRIMARY_ADMIN_COUNT"],
    warnings: [],
  },
  warnings: ["SERVER_PREVIEW_ONLY"],
};

test("migration preview client sends an explicit same-origin read-only request", async () => {
  let requestInit: RequestInit | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    requestInit = init;
    return new Response(JSON.stringify(validResponse), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const result = await cloudflareMigrationService.previewBackup(backup);
    assert.equal(result.previewOnly, true);
    assert.equal(result.writesPerformed, false);
    assert.equal(result.readyForImport, false);
    assert.equal(requestInit?.method, "POST");
    assert.equal(requestInit?.credentials, "same-origin");
    assert.equal(requestInit?.cache, "no-store");
    assert.equal(requestInit?.body, JSON.stringify(backup));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("migration preview client explains that server preview requires an admin session", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "forbidden" }), {
    status: 403,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareMigrationService.previewBackup(backup),
      (error: unknown) => error instanceof CloudflareMigrationPreviewError &&
        error.status === 403 && error.message.includes("administrateur"),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("migration preview client rejects a response that does not prove it was read-only", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({
    ...validResponse,
    writesPerformed: true,
  }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareMigrationService.previewBackup(backup),
      (error: unknown) => error instanceof CloudflareMigrationPreviewError &&
        error.code === "invalid_migration_preview_response",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
