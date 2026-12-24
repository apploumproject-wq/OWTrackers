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
