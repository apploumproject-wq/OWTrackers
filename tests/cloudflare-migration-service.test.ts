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
  remappingPlan: { valid: true, remappedUserCount: 0, issues: [], primaryAdminMappingRequiresConfirmation: true },
  relationshipReport: { valid: true, checkedReferenceCount: 0, issues: [] },
  importPlan: { valid: true, totalRecordCount: 0, countsByCollection: {}, issues: [] },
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

const importBackup: LocalMigrationBackupV1 = {
  ...backup,
  entries: {
    owtrackers_accounts_v2: [
      { id: "local-admin", username: "oldadmin", email: "old@example.test", fullName: "Old Admin", role: "admin", isPrimaryAdmin: true, passwordHash: "a".repeat(32) + "$" + "b".repeat(64) },
      { id: "local-agent", username: "agent.one", email: "agent@example.test", fullName: "Agent One", role: "employee", isPrimaryAdmin: false, passwordHash: "c".repeat(32) + "$" + "d".repeat(64) },
    ],
    owtrackers_companies_v1: [{ id: "company-1", name: "Company" }],
  },
  summary: { keyCount: 2, recordCount: 3, jsonBytes: 500 },
};

const importPreview = {
  ...validResponse,
  accountCount: 2,
  primaryAdminCount: 1,
  accountReconciliation: {
    safeToPrepare: false,
    requiresPrimaryAdminConfirmation: true,
    sourceAccountCount: 2,
    destinationAccountCount: 2,
    primaryAdminTargetId: "cloud-admin",
    items: [
      { sourceUserId: "local-admin", targetUserId: "cloud-admin", status: "primary_admin_confirmation_required" as const, reason: "confirm", passwordStrategy: "preserve_destination" as const },
      { sourceUserId: "local-agent", status: "create_new" as const, reason: "new account", passwordStrategy: "import_legacy_hash" as const },
    ],
    errors: [],
    warnings: [],
  },
};

const resumePreview = {
  ...importPreview,
  accountReconciliation: {
    ...importPreview.accountReconciliation,
    items: [
      importPreview.accountReconciliation.items[0],
      { sourceUserId: "local-agent", targetUserId: "local-agent", status: "match_existing" as const, reason: "created by earlier chunk", passwordStrategy: "preserve_destination" as const },
    ],
  },
};

test("migration import client prepares, resumes state, uploads chunks sequentially and finalizes", async () => {
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  const progress: number[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url === "/api/migration/prepare") {
      return new Response(JSON.stringify({
        batchId: "batch-1", status: "running", resumed: false, totalRecordCount: 2, chunkCount: 2,
        userMapping: { "local-admin": "cloud-admin", "local-agent": "local-agent" }, newUserTargetIds: ["local-agent"],
      }), { status: 201, headers: { "content-type": "application/json" } });
    }
    if (url === "/api/migration/state?batchId=batch-1") {
      return new Response(JSON.stringify({
        batchId: "batch-1", status: "running", sourceDigest: "a".repeat(64), summary: {},
        totalRecordCount: 2, importedRecordCount: 0, chunkCount: 2, importedChunkCount: 0,
        chunks: [
          { chunkKey: "users:users:0", target: "users", collection: "users", chunkIndex: 0, recordCount: 1, status: "pending" },
          { chunkKey: "app_records:companies:0", target: "app_records", collection: "companies", chunkIndex: 0, recordCount: 1, status: "pending" },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url === "/api/migration/chunk") {
      return new Response(JSON.stringify({ batchId: "batch-1", chunkKey: "app_records:companies:0", status: "imported" }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/migration/finalize") {
      return new Response(JSON.stringify({ status: "completed", alreadyCompleted: false }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    throw new Error("Unexpected request: " + url);
  }) as typeof fetch;
  try {
    const result = await cloudflareMigrationService.importBackup(
      importBackup,
      importPreview,
      true,
      (item) => progress.push(item.importedChunkCount),
    );
    assert.deepEqual(result, { batchId: "batch-1", alreadyCompleted: false });
    assert.deepEqual(calls.map((item) => item.url), [
      "/api/migration/prepare",
      "/api/migration/state?batchId=batch-1",
      "/api/migration/chunk",
      "/api/migration/chunk",
      "/api/migration/finalize",
    ]);
    assert.deepEqual(progress, [0, 1, 2]);
    assert.deepEqual(calls[0].body.userMapping, {
      "local-admin": "cloud-admin",
      "local-agent": "local-agent",
    });
    assert.equal(calls[2].body.chunk.chunkKey, "users:users:0");
    assert.equal(calls[3].body.chunk.chunkKey, "app_records:companies:0");
    assert.equal(calls[2].body.contentDigest.length, 64);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("migration import client resumes already acknowledged chunks without uploading them again", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url === "/api/migration/prepare") {
      return new Response(JSON.stringify({ batchId: "batch-1", status: "failed", resumed: true, totalRecordCount: 2, chunkCount: 2,
        userMapping: { "local-admin": "cloud-admin", "local-agent": "local-agent" }, newUserTargetIds: ["local-agent"] }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/migration/state?batchId=batch-1") {
      return new Response(JSON.stringify({
        batchId: "batch-1", status: "failed", sourceDigest: "a".repeat(64), summary: {},
        totalRecordCount: 2, importedRecordCount: 1, chunkCount: 2, importedChunkCount: 1,
        chunks: [
          { chunkKey: "users:users:0", target: "users", collection: "users", chunkIndex: 0, recordCount: 1, status: "imported" },
          { chunkKey: "app_records:companies:0", target: "app_records", collection: "companies", chunkIndex: 0, recordCount: 1, status: "pending" },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url === "/api/migration/chunk") {
      return new Response(JSON.stringify({ batchId: "batch-1", chunkKey: "app_records:companies:0", status: "imported" }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/migration/finalize") {
      return new Response(JSON.stringify({ status: "completed", alreadyCompleted: false }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    throw new Error("Unexpected request: " + url);
  }) as typeof fetch;
  try {
    const result = await cloudflareMigrationService.importBackup(importBackup, resumePreview, true);
    assert.deepEqual(result, { batchId: "batch-1", alreadyCompleted: false });
    assert.equal(urls.filter((url) => url === "/api/migration/chunk").length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("migration client requires explicit primary administrator confirmation before any request", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareMigrationService.importBackup(importBackup, importPreview, false),
      /confirmation explicite/,
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("migration client requires explicit confirmation before rollback", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareMigrationService.rollbackBackup("batch-1", importBackup, "a".repeat(64), false),
      /confirmation explicite/,
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
