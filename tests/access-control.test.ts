import assert from "node:assert/strict";
import test from "node:test";
import {
  canAccessPlanning,
  resolveEffectivePermissions,
} from "../cloudflare/worker/access-control.ts";

test("employee receives only the employee base permission set", () => {
  assert.deepEqual(resolveEffectivePermissions("employee", []), [
    "view:own_dashboard",
    "execute:treatments",
    "view:own_activities",
    "view:own_history",
    "view:own_stats",
    "view:own_profile",
  ]);
});

test("manager permissions are resolved independently of supervisor settings", () => {
  const manager = resolveEffectivePermissions("manager", [
    { permission: "manage:quality", enabled: 0 },
  ]);
  assert.ok(manager.includes("manage:employees"));
  assert.ok(manager.includes("manage:projects"));
  assert.ok(!manager.includes("manage:settings_permissions"));
});

test("supervisor receives defaults only before any configuration is saved", () => {
  const permissions = resolveEffectivePermissions("supervisor", []);
  assert.ok(permissions.includes("manage:employees"));
  assert.ok(permissions.includes("approve:outings"));
  assert.ok(!permissions.includes("export:reports"));
});

test("explicit all-disabled supervisor configuration stays disabled", () => {
  const permissions = resolveEffectivePermissions("supervisor", [
    { permission: "manage:employees", enabled: 0 },
    { permission: "manage:schedules", enabled: 0 },
    { permission: "manage:quality", enabled: 0 },
    { permission: "view:objectives_stats", enabled: 0 },
    { permission: "approve:outings", enabled: 0 },
    { permission: "export:reports", enabled: 0 },
  ]);
  assert.deepEqual(permissions, [
    "view:own_profile",
    "view:management_dashboard",
    "manage:leaves",
    "view:projects",
  ]);
});

test("unknown or duplicated stored permissions cannot grant extra access", () => {
  const permissions = resolveEffectivePermissions("supervisor", [
    { permission: "manage:quality", enabled: 1 },
    { permission: "manage:quality", enabled: 1 },
    { permission: "manage:settings_permissions", enabled: 1 },
    { permission: "manage:employees", enabled: 0 },
  ]);
  assert.equal(permissions.filter((permission) => permission === "manage:quality").length, 1);
  assert.ok(!permissions.includes("manage:settings_permissions"));
  assert.ok(!permissions.includes("manage:employees"));
});

test("planning access is opt-in for non-admin roles", () => {
  assert.equal(canAccessPlanning("employee", 1), true);
  assert.equal(canAccessPlanning("employee", 0), false);
  assert.equal(canAccessPlanning("supervisor", null), false);
  assert.equal(canAccessPlanning("manager", undefined), false);
  assert.equal(canAccessPlanning("admin", 0), true);
});
