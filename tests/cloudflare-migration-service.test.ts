import assert from "node:assert/strict";
import test from "node:test";
import {
  cloudflareMigrationService,
  CloudflareMigrationPreviewError,
} from "../src/services/cloudflareMigrationService";
import type { LocalMigrationBackupV1 } from "../src/services/localMigrationBackup";
import { cloudflareDataService, CloudflareDataError } from "../src/services/cloudflareDataService";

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


const validBootstrap = {
  schemaVersion: 1,
  actor: { id: "employee-1", fullName: "Employee One", role: "employee", isPrimaryAdmin: false },
  permissions: [],
  canAccessPlanning: false,
  users: [{ id: "employee-1", fullName: "Employee One", role: "employee", isPrimaryAdmin: false }],
  data: { companies: [{ id: "company-1" }], activities: [] },
  counts: { companies: 1, activities: 0 },
};

test("bootstrap client validates the read-only payload and uses same-origin no-store fetch", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(JSON.stringify(validBootstrap), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const result = await cloudflareDataService.getBootstrap();
    assert.equal(requestUrl, "/api/data/bootstrap");
    assert.equal(requestInit?.method, "GET");
    assert.equal(requestInit?.credentials, "same-origin");
    assert.equal(requestInit?.cache, "no-store");
    assert.equal(result.counts.companies, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bootstrap client rejects inconsistent collection counts and malformed users", async () => {
  for (const payload of [
    { ...validBootstrap, counts: { companies: 2, activities: 0 } },
    { ...validBootstrap, users: [{ fullName: "No stable ID" }] },
  ]) {
    globalThis.fetch = (async () => new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
    try {
      await assert.rejects(
        cloudflareDataService.getBootstrap(),
        (error: unknown) => error instanceof CloudflareDataError &&
          error.status === 502 && error.code === "invalid_bootstrap_response",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

test("bootstrap client translates expired sessions without accepting an error payload as data", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({
    error: "authentication_required",
  }), {
    status: 401,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;
  try {
    await assert.rejects(
      cloudflareDataService.getBootstrap(),
      (error: unknown) => error instanceof CloudflareDataError &&
        error.status === 401 && error.message.includes("reconnecter"),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
