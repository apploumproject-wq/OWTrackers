import assert from "node:assert/strict";
import test from "node:test";
import worker, { type Env } from "../cloudflare/worker/index";

const env = {
  // The origin guard must reject these requests before any database access.
  DB: {
    prepare() {
      throw new Error("Database must not be accessed for a rejected origin.");
    },
  },
} as unknown as Env;

test("Worker rejects cross-origin API GET requests before accessing D1", async () => {
  const response = await worker.fetch(
    new Request("https://owtrackers.example/api/auth/status", {
      method: "GET",
      headers: { origin: "https://attacker.example" },
    }),
    env,
  );

  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "origin_not_allowed" });
});

test("Worker rejects cross-origin API POST requests before accessing D1", async () => {
  const response = await worker.fetch(
    new Request("https://owtrackers.example/api/auth/logout", {
      method: "POST",
      headers: {
        origin: "https://attacker.example",
        "content-type": "application/json",
      },
      body: "{}",
    }),
    env,
  );

  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "origin_not_allowed" });
});

test("Worker rejects API POST requests with a missing Origin header", async () => {
  const response = await worker.fetch(
    new Request("https://owtrackers.example/api/auth/logout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
    env,
  );

  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "origin_not_allowed" });
});
