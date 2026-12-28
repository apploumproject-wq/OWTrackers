import assert from "node:assert/strict";
import test from "node:test";
import { readLocalDataSnapshot, type LocalStorageReader } from "../src/services/localDataSnapshot";

class MemoryStorage implements LocalStorageReader {
  constructor(private readonly values: Record<string, string>) {}
  get length(): number { return Object.keys(this.values).length; }
  getItem(key: string): string | null { return this.values[key] ?? null; }
  key(index: number): string | null { return Object.keys(this.values).sort()[index] ?? null; }
}

test("local snapshot reads known arrays without changing storage", () => {
  const storage = new MemoryStorage({
    owtrackers_companies_v1: JSON.stringify([{ id: "company-1", name: "A" }]),
    owtrackers_schedules_v2: "[]",
    owtrackers_company_task_map_v1: JSON.stringify({ "company-1": ["task-1"] }),
  });
  const snapshot = readLocalDataSnapshot(storage);
  assert.deepEqual(snapshot.companies, [{ id: "company-1", name: "A" }]);
  assert.deepEqual(snapshot.schedules, []);
  assert.deepEqual(snapshot.company_task_map, [
    { id: "company-1", taskIds: ["task-1"] },
  ]);
  assert.equal(storage.length, 3);
});

test("malformed local keys remain incomplete instead of becoming empty", () => {
  const snapshot = readLocalDataSnapshot(new MemoryStorage({
    owtrackers_companies_v1: "{bad-json",
    owtrackers_tasks_v1: JSON.stringify({ not: "an array" }),
  }));
  assert.equal(snapshot.companies, undefined);
  assert.equal(snapshot.tasks, undefined);
  assert.deepEqual(snapshot.projects, []);
});

test("absent legacy keys match the import planner behavior and represent empty collections", () => {
  const snapshot = readLocalDataSnapshot(new MemoryStorage({}));
  assert.equal(snapshot.companies?.length, 3);
  assert.deepEqual(snapshot.schedules, []);
  assert.deepEqual(snapshot.admin_config, [{ id: "__global__", lunchBreakMinutes: 60, morningBreakMinutes: 20, afternoonBreakMinutes: 20, lateToleranceMinutes: 5 }]);
  assert.equal(snapshot.company_task_map?.length, 3);
  assert.equal(snapshot.tasks?.length, 5);
  assert.equal(snapshot.reference_times?.length, 15);
  assert.equal(snapshot.quality_criteria?.length, 5);
  assert.equal(snapshot.form_templates?.length, 4);
  assert.deepEqual(snapshot.planning_day_counts, []);
  assert.deepEqual(snapshot.shift_states, []);
  assert.deepEqual(snapshot.activities, []);
});

test("per-user shift and activity keys are flattened with stable owner identity", () => {
  const snapshot = readLocalDataSnapshot(new MemoryStorage({
    "owtrackers_shift_v2_user-1": JSON.stringify({
      userId: "user-1", serviceStatus: "present",
    }),
    "owtrackers_activities_v3_user-1": JSON.stringify([
      { id: "activity-1", userId: "user-1" },
    ]),
  }));
  assert.deepEqual(snapshot.shift_states, [
    { id: "user-1", userId: "user-1", serviceStatus: "present" },
  ]);
  assert.deepEqual(snapshot.activities, [
    { id: "activity-1", userId: "user-1" },
  ]);
});

test("malformed per-user records and owner mismatches invalidate the collection instead of hiding rows", () => {
  const snapshot = readLocalDataSnapshot(new MemoryStorage({
    "owtrackers_activities_v3_user-1": JSON.stringify([{ noStableId: true }]),
  }));
  assert.equal(snapshot.activities, undefined);
  const wrongOwner = readLocalDataSnapshot(new MemoryStorage({
    "owtrackers_activities_v3_user-1": JSON.stringify([{ id: "activity-1", userId: "user-2" }]),
  }));
  assert.equal(wrongOwner.activities, undefined);
});

test("singleton, schedules and planning aggregate use Cloudflare canonical IDs", () => {
  const snapshot = readLocalDataSnapshot(new MemoryStorage({
    owtrackers_admin_config_v1: JSON.stringify({ lunchBreakMinutes: 30 }),
    owtrackers_planning_day_counts_v1: JSON.stringify({ "2026-12-28": 12 }),
  }));
  assert.deepEqual(snapshot.admin_config, [{ lunchBreakMinutes: 30, id: "__global__" }]);
  assert.deepEqual(snapshot.planning_day_counts, [{ id: "2026-12-28", count: 12 }]);
});

test("malformed admin configuration stays incomplete instead of being compared as valid", () => {
  const snapshot = readLocalDataSnapshot(new MemoryStorage({
    owtrackers_admin_config_v1: JSON.stringify({ morningBreakMinutes: 20 }),
  }));
  assert.equal(snapshot.admin_config, undefined);
});

test("schedule rows use userId as the stable record ID", () => {
  const snapshot = readLocalDataSnapshot(new MemoryStorage({
    owtrackers_schedules_v2: JSON.stringify([{ userId: "user-7", plannedStart: "08:00" }]),
  }));
  assert.deepEqual(snapshot.schedules, [{ userId: "user-7", plannedStart: "08:00", id: "user-7" }]);
});

test("invalid planning aggregate values remain incomplete", () => {
  const snapshot = readLocalDataSnapshot(new MemoryStorage({
    owtrackers_planning_day_counts_v1: JSON.stringify({ "2026-12-28": -1 }),
  }));
  assert.equal(snapshot.planning_day_counts, undefined);
});

test("local repository implements the shared read-only contract", async () => {
  const { createLocalReadOnlyRepository } = await import("../src/services/localDataSnapshot");
  const storage = new MemoryStorage({
    owtrackers_companies_v1: JSON.stringify([{ id: "company-2" }]),
  });
  const repository = createLocalReadOnlyRepository(storage);
  assert.equal(repository.source, "local");
  assert.equal(repository.isEnabled(), true);
  assert.deepEqual((await repository.loadSnapshot()).companies, [{ id: "company-2" }]);
});

test("local repository can be disabled without reading storage", async () => {
  const { createLocalReadOnlyRepository } = await import("../src/services/localDataSnapshot");
  const repository = createLocalReadOnlyRepository(new MemoryStorage({}), false);
  assert.equal(repository.isEnabled(), false);
  await assert.rejects(repository.loadSnapshot(), /Lecture locale désactivée/);
});

test("migration-aware snapshot remaps user references without changing business IDs", () => {
  const snapshot = readLocalDataSnapshot(new MemoryStorage({
    owtrackers_schedules_v2: JSON.stringify([{ userId: "old-user", plannedStart: "08:00" }]),
    owtrackers_companies_v1: JSON.stringify([{ id: "company-1", name: "Alpha" }]),
    "owtrackers_shift_v2_old-user": JSON.stringify({ userId: "old-user", status: "present" }),
    "owtrackers_activities_v3_old-user": JSON.stringify([{ id: "activity-1", userId: "old-user" }]),
  }), { "old-user": "new-user" });
  assert.deepEqual(snapshot.schedules, [{ userId: "new-user", plannedStart: "08:00", id: "new-user" }]);
  assert.deepEqual(snapshot.shift_states, [{ userId: "new-user", status: "present", id: "new-user" }]);
  assert.deepEqual(snapshot.activities, [{ id: "activity-1", userId: "new-user" }]);
  assert.deepEqual(snapshot.companies, [{ id: "company-1", name: "Alpha" }]);
});

test("migration-aware snapshot marks user-owned collections incomplete when a mapping is missing", () => {
  const snapshot = readLocalDataSnapshot(new MemoryStorage({
    owtrackers_schedules_v2: JSON.stringify([{ userId: "unmapped-user" }]),
  }), {});
  assert.equal(snapshot.schedules, undefined);
});
