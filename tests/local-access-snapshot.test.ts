import assert from "node:assert/strict";
import test from "node:test";
import { BASE_ROLE_PERMISSIONS, CONFIGURABLE_SUPERVISOR_PERMISSIONS } from "../src/core/permissions";
import { readLocalAccessSnapshot } from "../src/services/localAccessSnapshot";
import type { LocalStorageReader } from "../src/services/localDataSnapshot";

class MemoryStorage implements LocalStorageReader {
  reads = 0;
  writes = 0;
  constructor(private readonly values: Record<string, string>) {}
  get length(): number { return Object.keys(this.values).length; }
  getItem(key: string): string | null { this.reads += 1; return this.values[key] ?? null; }
  key(index: number): string | null { return Object.keys(this.values).sort()[index] ?? null; }
}

test("absent access keys reproduce the legacy getter defaults without writing", () => {
  const storage = new MemoryStorage({});
  const result = readLocalAccessSnapshot(storage);
  assert.deepEqual(
    result.supervisorPermissions,
    BASE_ROLE_PERMISSIONS.supervisor
      .filter((permission) => CONFIGURABLE_SUPERVISOR_PERMISSIONS.includes(permission))
      .sort()
  );
  assert.deepEqual(result.planningAccessUserIds, []);
  assert.deepEqual(result.issues, []);
  assert.equal(storage.writes, 0);
});

test("legacy stored supervisor defaults are projected to Worker-configurable permissions", () => {
  const storage = new MemoryStorage({
    owtrackers_supervisor_perms_v1: JSON.stringify(BASE_ROLE_PERMISSIONS.supervisor),
  });
  const result = readLocalAccessSnapshot(storage);
  assert.deepEqual(
    result.supervisorPermissions,
    BASE_ROLE_PERMISSIONS.supervisor
      .filter((permission) => CONFIGURABLE_SUPERVISOR_PERMISSIONS.includes(permission))
      .sort()
  );
  assert.deepEqual(result.issues, []);
});

test("unknown stored supervisor permissions make the access snapshot incomplete", () => {
  const result = readLocalAccessSnapshot(new MemoryStorage({
    owtrackers_supervisor_perms_v1: JSON.stringify(["permission:unknown"]),
  }));
  assert.equal(result.supervisorPermissions, undefined);
  assert.ok(result.issues.some((issue) => issue.code === "LOCAL_SUPERVISOR_PERMISSIONS_INCOMPLETE"));
});

test("an explicitly stored empty supervisor permission list stays empty", () => {
  const result = readLocalAccessSnapshot(new MemoryStorage({
    owtrackers_supervisor_perms_v1: "[]",
  }));
  assert.deepEqual(result.supervisorPermissions, []);
  assert.deepEqual(result.issues, []);
});

test("stored access values are read independently and planning IDs are remapped", () => {
  const storage = new MemoryStorage({
    owtrackers_supervisor_perms_v1: JSON.stringify(["manage:quality", "manage:schedules"]),
    owtrackers_planning_access_users_v1: JSON.stringify(["local-1", "local-2"]),
  });
  const result = readLocalAccessSnapshot(storage, {
    "local-1": "cloud-1",
    "local-2": "cloud-2",
  });
  assert.deepEqual(result.supervisorPermissions, ["manage:quality", "manage:schedules"]);
  assert.deepEqual(result.planningAccessUserIds, ["cloud-1", "cloud-2"]);
  assert.deepEqual(result.issues, []);
  assert.equal(storage.writes, 0);
});

test("malformed access keys remain incomplete instead of falling back silently", () => {
  const storage = new MemoryStorage({
    owtrackers_supervisor_perms_v1: "{bad-json",
    owtrackers_planning_access_users_v1: JSON.stringify(["user-1", 42]),
  });
  const result = readLocalAccessSnapshot(storage);
  assert.equal(result.supervisorPermissions, undefined);
  assert.equal(result.planningAccessUserIds, undefined);
  assert.deepEqual(result.issues, [
    { code: "LOCAL_SUPERVISOR_PERMISSIONS_INCOMPLETE" },
    { code: "LOCAL_PLANNING_ACCESS_INCOMPLETE" },
  ]);
  assert.equal(storage.writes, 0);
});

test("duplicate values and unmapped planning users are reported", () => {
  const duplicate = readLocalAccessSnapshot(new MemoryStorage({
    owtrackers_planning_access_users_v1: JSON.stringify(["user-1", "user-1"]),
  }));
  assert.equal(duplicate.planningAccessUserIds, undefined);
  assert.ok(duplicate.issues.some((issue) => issue.code === "LOCAL_PLANNING_ACCESS_INCOMPLETE"));

  const unmapped = readLocalAccessSnapshot(new MemoryStorage({
    owtrackers_planning_access_users_v1: JSON.stringify(["user-1", "user-2"]),
  }), { "user-1": "cloud-1" });
  assert.equal(unmapped.planningAccessUserIds, undefined);
  assert.ok(unmapped.issues.some((issue) => issue.code === "LOCAL_PLANNING_ACCESS_USER_UNMAPPED"));
});

test("non-empty planning access is incomplete until an explicit ID mapping is supplied", () => {
  const result = readLocalAccessSnapshot(new MemoryStorage({
    owtrackers_planning_access_users_v1: JSON.stringify(["local-user-1"]),
  }));
  assert.equal(result.planningAccessUserIds, undefined);
  assert.ok(result.issues.some((issue) => issue.code === "LOCAL_PLANNING_ACCESS_MAPPING_REQUIRED"));
});

test("many-to-one planning ID mappings are rejected", () => {
  const result = readLocalAccessSnapshot(new MemoryStorage({
    owtrackers_planning_access_users_v1: JSON.stringify(["user-1", "user-2"]),
  }), { "user-1": "cloud-1", "user-2": "cloud-1" });
  assert.equal(result.planningAccessUserIds, undefined);
  assert.ok(result.issues.some((issue) => issue.code === "DUPLICATE_MAPPED_LOCAL_PLANNING_ACCESS_USER"));
});
