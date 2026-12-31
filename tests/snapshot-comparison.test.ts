import assert from "node:assert/strict";
import { test } from "node:test";
import { compareLocalSnapshotToBootstrap, compareSnapshots } from "../src/services/snapshotComparison";

test("matching IDs and records produce a matched result independent of object key order", () => {
  const result = compareSnapshots({
    collections: ["companies"],
    local: { companies: [{ id: "c1", name: "Alpha", active: true }] },
    remote: { companies: [{ active: true, name: "Alpha", id: "c1" }] },
  });
  assert.equal(result.status, "matched");
  assert.equal(result.totals.matched, 1);
});

test("reports rows missing on either side and changed records by ID", () => {
  const result = compareSnapshots({
    collections: ["projects"],
    local: {
      projects: [
        { id: "p1", name: "Old name" },
        { id: "p2", name: "Only local" },
      ],
    },
    remote: {
      projects: [
        { id: "p1", name: "New name" },
        { id: "p3", name: "Only remote" },
      ],
    },
  });
  const item = result.collections[0];
  assert.equal(result.status, "different");
  assert.deepEqual(item.missingRemoteIds, ["p2"]);
  assert.deepEqual(item.missingLocalIds, ["p3"]);
  assert.deepEqual(item.mismatchedIds, ["p1"]);
});

test("reports duplicate IDs and records without stable IDs without exposing payloads", () => {
  const result = compareSnapshots({
    collections: ["activities"],
    local: { activities: [{ id: "a1" }, { id: "a1" }, { value: "private" }] },
    remote: { activities: [{ id: "a1" }, { value: "private remote" }] },
  });
  const item = result.collections[0];
  assert.equal(item.status, "different");
  assert.deepEqual(item.duplicateLocalIds, ["a1"]);
  assert.equal(item.unkeyedLocalCount, 1);
  assert.equal(item.unkeyedRemoteCount, 1);
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("missing collections are incomplete rather than silently interpreted as empty", () => {
  const result = compareSnapshots({
    collections: ["companies", "tasks"],
    local: { companies: [] },
    remote: { companies: [], tasks: [] },
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.collections[1].status, "incomplete");
  assert.equal(result.collections[1].localCount, null);
});

test("supports an explicit collection subset and deduplicates requested names", () => {
  const result = compareSnapshots({
    collections: ["companies", "companies"],
    local: { companies: [] },
    remote: { companies: [] },
  });
  assert.equal(result.collections.length, 1);
  assert.equal(result.status, "matched");
});

test("compares local migration collections against bootstrap data only", () => {
  const result = compareLocalSnapshotToBootstrap(
    { companies: [{ id: "c1", name: "Alpha" }], tasks: [] },
    {
      schemaVersion: 1,
      data: { companies: [{ name: "Alpha", id: "c1" }], tasks: [] },
    },
    ["companies", "tasks"],
  );
  assert.equal(result.status, "matched");
  assert.equal(result.totals.matched, 2);
  assert.equal(result.totals.incomplete, 0);
});

test("unsupported bootstrap schema is never reported as a successful comparison", () => {
  const result = compareLocalSnapshotToBootstrap(
    { companies: [] },
    { schemaVersion: 2, data: { companies: [] } },
  );
  assert.equal(result.status, "incomplete");
});
