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
