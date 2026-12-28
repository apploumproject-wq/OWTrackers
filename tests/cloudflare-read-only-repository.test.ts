import assert from "node:assert/strict";
import test from "node:test";
import {
  createCloudflareReadOnlyRepository,
  CloudflareReadOnlyDisabledError,
} from "../src/services/cloudflareReadOnlyRepository";

const snapshot = {
  schemaVersion: 1 as const,
  actor: { id: "admin-1", fullName: "Admin", role: "admin" as const, isPrimaryAdmin: true },
  permissions: ["view:management_dashboard"],
  canAccessPlanning: true,
  users: [],
  data: { companies: [{ id: "company-1" }] },
  counts: { companies: 1 },
};

test("Cloudflare repository is disabled by default and does not call the API", async () => {
  let calls = 0;
  const repository = createCloudflareReadOnlyRepository({
    async getBootstrap() {
      calls += 1;
      return snapshot;
    },
  });
  assert.equal(repository.source, "cloudflare");
  assert.equal(repository.isEnabled(), false);
  await assert.rejects(
    repository.loadSnapshot(),
    (error: unknown) => error instanceof CloudflareReadOnlyDisabledError &&
      error.code === "cloudflare_read_only_disabled",
  );
  assert.equal(calls, 0);
});

test("enabled Cloudflare repository exposes the read-only bootstrap snapshot", async () => {
  let calls = 0;
  const repository = createCloudflareReadOnlyRepository({
    async getBootstrap() {
      calls += 1;
      return snapshot;
    },
  }, true);
  assert.equal(repository.source, "cloudflare");
  assert.equal(repository.isEnabled(), true);
  assert.deepEqual(await repository.loadSnapshot(), snapshot);
  assert.equal(calls, 1);
  assert.equal("mutate" in repository, false);
  assert.equal("save" in repository, false);
});
