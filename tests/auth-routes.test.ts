import assert from "node:assert/strict";
import test from "node:test";
import worker, { type Env } from "../cloudflare/worker/index";

class FakeStatement {
  constructor(
    private readonly query: string,
    private readonly primaryAdmin: boolean,
    private readonly identifierMatches = 0,
  ) {}
  bind(..._values: unknown[]): this { return this; }

  async first<T>(): Promise<T | null> {
    if (this.query.includes("SELECT id FROM users WHERE is_primary_admin = 1")) {
      return this.primaryAdmin ? ({ id: "primary-admin" } as T) : null;
    }
    if (this.query.includes("SELECT COUNT(*) AS total FROM login_attempts")) {
      return { total: 0 } as T;
    }
    if (this.query.includes("SELECT COUNT(*) AS total FROM users") &&
        this.query.includes("username_normalized = ?")) {
      return { total: this.identifierMatches } as T;
    }
    return null;
  }

  async run(): Promise<{ success: boolean; meta?: { changes?: number } }> {
    return { success: true, meta: { changes: 1 } };
  }
}

function testEnv(primaryAdmin = false, identifierMatches = 0): Env {
  return {
    APP_ORIGIN: "https://owtrackers.example",
    DB: {
      prepare: (query: string) => new FakeStatement(query, primaryAdmin, identifierMatches),
    },
  } as unknown as Env;
}

test("auth status reports an uninitialized destination when no primary admin exists", async () => {
  const response = await worker.fetch(
    new Request("https://owtrackers.example/api/auth/status"),
    testEnv(false),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { initialized: false });
});

test("auth status reports initialized when a primary admin exists", async () => {
  const response = await worker.fetch(
    new Request("https://owtrackers.example/api/auth/status"),
    testEnv(true),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { initialized: true });
});

test("primary admin setup rejects a missing or incorrect setup secret before database access", async () => {
  const env = {
    APP_ORIGIN: "https://owtrackers.example",
    SETUP_SECRET: "expected-secret",
    DB: {
      prepare() {
        throw new Error("Database must not be accessed for an invalid setup secret.");
      },
    },
  } as unknown as Env;
  const response = await worker.fetch(
    new Request("https://owtrackers.example/api/auth/setup", {
      method: "POST",
      headers: {
        origin: "https://owtrackers.example",
        "content-type": "application/json",
        "x-owtrackers-setup-key": "wrong-secret",
      },
      body: JSON.stringify({
        username: "admin",
        fullName: "Primary Admin",
        password: "a-long-enough-password",
      }),
    }),
    env,
  );
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "setup_not_authorized" });
});

test("login rejects ambiguous identifiers instead of selecting an arbitrary account", async () => {
  const response = await worker.fetch(
    new Request("https://owtrackers.example/api/auth/login", {
      method: "POST",
      headers: {
        origin: "https://owtrackers.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ identifier: "shared-identifier", password: "any-password" }),
    }),
    testEnv(false, 2),
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Identifiant ou mot de passe incorrect." });
});
