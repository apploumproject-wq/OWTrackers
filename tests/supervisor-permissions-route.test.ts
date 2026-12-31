import assert from "node:assert/strict";
import test from "node:test";
import worker, { type Env } from "../cloudflare/worker/index";

const token = "B".repeat(43);
const actor = {
  id: "cloud-admin", username: "cloudadmin", username_normalized: "cloudadmin",
  matricule: null, matricule_normalized: null, email: "admin@example.test",
  email_normalized: "admin@example.test", full_name: "Cloud Admin", role: "admin",
  account_status: "actif", is_primary_admin: 1, password_hash: "private", profile_json: "{}",
};

function makeEnv() {
  let receipt: { actor_user_id: string; request_digest: string; response_json: string } | null = null;
  let batchCalls = 0;
  const db = {
    prepare(query: string) {
      let values: unknown[] = [];
      const statement = {
        bind(...args: unknown[]) { values = args; return statement; },
        async first<T>() {
          if (query.includes("FROM sessions s JOIN users u")) return actor as T;
          if (query.includes("FROM data_mutation_receipts WHERE operation_id")) return receipt as T | null;
          if (query.includes("COUNT(*) AS total FROM supervisor_permissions")) return { total: 6 } as T;
          return null;
        },
        async all<T>() {
          if (query.includes("SELECT permission FROM supervisor_permissions WHERE enabled = 1")) {
            return { results: [{ permission: "manage:employees" }] as T[] };
          }
          return { results: [] as T[] };
        },
        async run() { return { success: true, meta: { changes: 1 } }; },
      };
      return statement;
    },
    async batch(statements: Array<{ bind?: (...args: unknown[]) => unknown }>) {
      batchCalls += 1;
      const receiptStatement = statements[statements.length - 1] as unknown as {
        __values?: unknown[];
      };
      // The fake captures the receipt values via the prepare closure below.
      void receiptStatement;
      return statements.map(() => ({ success: true }));
    },
  };
  // Wrap prepare to capture the receipt statement's bound values when batch is called.
  const originalPrepare = db.prepare.bind(db);
  const prepared: Array<{ query: string; values: unknown[] }> = [];
  db.prepare = ((query: string) => {
    let values: unknown[] = [];
    const statement = {
      bind(...args: unknown[]) { values = args; return statement; },
      async first<T>() {
        if (query.includes("FROM sessions s JOIN users u")) return actor as T;
        if (query.includes("FROM data_mutation_receipts WHERE operation_id")) return receipt as T | null;
        if (query.includes("COUNT(*) AS total FROM supervisor_permissions")) return { total: 6 } as T;
        return null;
      },
      async all<T>() {
        if (query.includes("SELECT permission FROM supervisor_permissions WHERE enabled = 1")) {
          return { results: [{ permission: "manage:employees" }] as T[] };
        }
        return { results: [] as T[] };
      },
      async run() { return { success: true, meta: { changes: 1 } }; },
    };
    prepared.push({ query, get values() { return values; } });
    return statement;
  }) as typeof db.prepare;
  db.batch = (async (statements: unknown[]) => {
    batchCalls += 1;
    const item = prepared.filter((entry) => entry.query.includes("INSERT INTO data_mutation_receipts")).at(-1);
    if (item) {
      receipt = {
        actor_user_id: String(item.values[1]),
        request_digest: String(item.values[2]),
        response_json: String(item.values[3]),
      };
    }
    return statements.map(() => ({ success: true }));
  }) as typeof db.batch;
  return {
    env: { APP_ORIGIN: "https://owtrackers.example", DB: db } as unknown as Env,
    get batchCalls() { return batchCalls; },
  };
}

function request(operationId: string, permissions: string[]) {
  return new Request("https://owtrackers.example/api/access/supervisor-permissions", {
    method: "POST",
    headers: {
      origin: "https://owtrackers.example",
      cookie: `__Host-owtrackers_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ operationId, permissions }),
  });
}

test("supervisor permission update stores a receipt and replays identical retries", async () => {
  const fake = makeEnv();
  const operationId = "operation-supervisor-permissions-0001";
  const first = await worker.fetch(request(operationId, ["manage:quality"]), fake.env);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { ok: true, enabled: ["manage:quality"] });
  assert.equal(fake.batchCalls, 1);

  const retry = await worker.fetch(request(operationId, ["manage:quality"]), fake.env);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { ok: true, enabled: ["manage:quality"], replayed: true });
  assert.equal(fake.batchCalls, 1);
});

test("supervisor permission update rejects reuse of an operation ID with different permissions", async () => {
  const fake = makeEnv();
  const operationId = "operation-supervisor-permissions-0002";
  const first = await worker.fetch(request(operationId, ["manage:quality"]), fake.env);
  assert.equal(first.status, 200);
  const conflict = await worker.fetch(request(operationId, ["manage:schedules"]), fake.env);
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: "operation_id_conflict" });
  assert.equal(fake.batchCalls, 1);
});

test("supervisor permission update requires an operation ID", async () => {
  const fake = makeEnv();
  const response = await worker.fetch(request("short", ["manage:quality"]), fake.env);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "invalid_operation_id" });
  assert.equal(fake.batchCalls, 0);
});
