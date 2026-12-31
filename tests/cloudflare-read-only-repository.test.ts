import assert from "node:assert/strict";
import test from "node:test";
import {
  createCloudflareReadOnlyRepository,
  CloudflareReadOnlyDisabledError,
  createCloudflareDomainReadOnlyRepository,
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


const bootstrapCollections = [
  "admin_config", "schedules", "outing_requests", "companies", "tasks",
  "company_task_map", "teams", "reference_times", "objectives",
  "quality_criteria", "quality_records", "correction_requests",
  "legacy_audit_logs", "projects", "form_templates", "leaves",
  "planning_manual_rows", "planning_day_counts", "shift_states", "activities",
];

function completeBootstrap() {
  const data = Object.fromEntries(bootstrapCollections.map((key) => [key, [{ id: key + "-1" }]]));
  const counts = Object.fromEntries(bootstrapCollections.map((key) => [key, 1]));
  return {
    ...snapshot,
    data,
    counts,
    versions: { companies: { "company-1": "2026-12-31T08:00:00.000Z" } },
  };
}

test("Cloudflare domain repository normalizes the complete bootstrap into common collections", async () => {
  const repository = createCloudflareDomainReadOnlyRepository({
    async getBootstrap() { return completeBootstrap(); },
  }, true);
  const result = await repository.loadSnapshot();
  assert.equal(result.collections.companies?.[0] && (result.collections.companies[0] as { id: string }).id, "companies-1");
  assert.deepEqual(result.versions.companies, { "company-1": "2026-12-31T08:00:00.000Z" });
  assert.equal(result.actor.id, "admin-1");
  assert.equal(result.canAccessPlanning, true);
});

test("Cloudflare domain repository rejects a bootstrap with a missing collection", async () => {
  const incomplete = completeBootstrap();
  delete incomplete.data.activities;
  delete incomplete.counts.activities;
  const repository = createCloudflareDomainReadOnlyRepository({
    async getBootstrap() { return incomplete; },
  }, true);
  await assert.rejects(repository.loadSnapshot(), /exactement les collections attendues/);
});

test("Cloudflare domain repository rejects inconsistent collection counts", async () => {
  const incomplete = completeBootstrap();
  incomplete.counts.companies = 0;
  const repository = createCloudflareDomainReadOnlyRepository({
    async getBootstrap() { return incomplete; },
  }, true);
  await assert.rejects(repository.loadSnapshot(), /incomplète/);
});
