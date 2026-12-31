import assert from "node:assert/strict";
import test from "node:test";
import type { AppUser } from "../src/core/types";
import { createAuthService } from "../src/services/authService";

test("auth service delegates login, initial setup and session operations to its adapter", async () => {
  const user = { id: "admin-1", role: "admin" } as AppUser;
  const calls: string[] = [];
  let sessionId: string | null = null;
  const service = createAuthService({
    async authenticateUser(identifier, password) {
      calls.push(`login:${identifier}:${password}`);
      return { user };
    },
    async initializePrimaryAdmin(input) {
      calls.push(`setup:${input.username}`);
      return { user };
    },
    getSessionUser() {
      calls.push("getSessionUser");
      return sessionId ? user : null;
    },
    setSessionUser(userId) {
      calls.push(`setSessionUser:${userId ?? "null"}`);
      sessionId = userId;
    },
    isSystemInitialized() {
      calls.push("isSystemInitialized");
      return true;
    },
    hasAnyAdmin() {
      calls.push("hasAnyAdmin");
      return true;
    },
  } as never);

  assert.deepEqual(await service.authenticateUser("admin", "secret"), { user });
  assert.deepEqual(
    await service.initializePrimaryAdmin({
      username: "admin",
      fullName: "Admin User",
      password: "long-password",
    }),
    { user }
  );
  service.setSessionUser(user.id);
  assert.equal(service.getSessionUser(), user);
  service.setSessionUser(null);
  assert.equal(service.getSessionUser(), null);
  assert.equal(service.needsInitialSetup(), false);
  assert.deepEqual(calls, [
    "login:admin:secret",
    "setup:admin",
    "setSessionUser:admin-1",
    "getSessionUser",
    "setSessionUser:null",
    "getSessionUser",
    "isSystemInitialized",
    "hasAnyAdmin",
  ]);
});

test("auth service requests setup when the local system is not initialized", () => {
  const service = createAuthService({
    authenticateUser: async () => ({}),
    initializePrimaryAdmin: async () => ({}),
    getSessionUser: () => null,
    setSessionUser: () => undefined,
    isSystemInitialized: () => false,
    hasAnyAdmin: () => false,
  } as never);

  assert.equal(service.needsInitialSetup(), true);
});
