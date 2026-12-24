import assert from "node:assert/strict";
import test from "node:test";
import worker, { type Env } from "../cloudflare/worker/index";

const token = "A".repeat(43);
const actorRow = {
  id: "employee-1",
  username: "employee",
  username_normalized: "employee",
  matricule: "OW-0001",
  matricule_normalized: "ow-0001",
  email: null,
  email_normalized: null,
  full_name: "Employee One",
  role: "employee",
  account_status: "actif",
  is_primary_admin: 0,
  password_hash: "not-returned",
  profile_json: JSON.stringify({ site: "Site A", teamId: "team-a", supervisorId: "supervisor-a" }),
};
const accountRows = [{
  id: "employee-1", username: "employee", matricule: "OW-0001", email: null,
  full_name: "Employee One", role: "employee", account_status: "actif",
  is_primary_admin: 0, profile_json: actorRow.profile_json,
}];
const recordRows = [
  { collection: "companies", record_id: "company-1", owner_user_id: null, payload: JSON.stringify({ id: "company-1", name: "Shared Company" }) },
  { collection: "activities", record_id: "activity-own", owner_user_id: "employee-1", payload: JSON.stringify({ id: "activity-own", userId: "employee-1" }) },
  { collection: "activities", record_id: "activity-other", owner_user_id: "employee-2", payload: JSON.stringify({ id: "activity-other", userId: "employee-2" }) },
  { collection: "audit_logs", record_id: "audit-1", owner_user_id: null, payload: JSON.stringify({ id: "audit-1", action: "private" }) },
];

class FakeStatement {
  constructor(private readonly query: string, private readonly pendingImports = 0) {}
  bind(..._values: unknown[]): this { return this; }

  async first<T>(): Promise<T | null> {
    if (this.query.includes("FROM migration_batches")) return { total: this.pendingImports } as T;
    if (this.query.includes("FROM sessions s JOIN users u")) return actorRow as T;
    if (this.query.includes("COUNT(*) AS total FROM app_records")) return { total: recordRows.length } as T;
    if (this.query.includes("FROM planning_access")) return null;
    return null;
  }

  async all<T>(): Promise<{ results?: T[] }> {
    if (this.query.includes("FROM users")) return { results: accountRows as T[] };
    if (this.query.includes("FROM app_records")) return { results: recordRows as T[] };
    if (this.query.includes("FROM supervisor_permissions")) return { results: [] };
    return { results: [] };
  }

  async run(): Promise<{ success: boolean; meta?: { changes?: number } }> {
    return { success: true, meta: { changes: 0 } };
  }
}

function testEnv(pendingImports = 0): Env {
  return {
    DB: {
      prepare: (query: string) => new FakeStatement(query, pendingImports),
    },
  } as unknown as Env;
}

test("bootstrap route authenticates and filters employee data before returning it", async () => {
  const request = new Request("https://owtrackers.example/api/data/bootstrap", {
    method: "GET",
    headers: { cookie: `__Host-owtrackers_session=${token}` },
  });
  const response = await worker.fetch(request, testEnv());
  assert.equal(response.status, 200);
  const body = await response.json() as {
    actor: { id: string };
    users: Array<{ id: string; passwordHash?: string }>;
    data: Record<string, Array<{ id?: string; userId?: string }>>;
  };
  assert.equal(body.actor.id, "employee-1");
  assert.deepEqual(body.users.map((user) => user.id), ["employee-1"]);
  assert.equal("passwordHash" in body.users[0], false);
  assert.deepEqual(body.data.companies.map((row) => row.id), ["company-1"]);
  assert.deepEqual(body.data.activities.map((row) => row.id), ["activity-own"]);
  assert.equal("audit_logs" in body.data, false);
});

test("bootstrap route rejects requests without an authenticated session", async () => {
  const request = new Request("https://owtrackers.example/api/data/bootstrap", { method: "GET" });
  const response = await worker.fetch(request, testEnv());
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "authentication_required" });
});


test("bootstrap refuses to expose partially imported data", async () => {
  for (const pendingImports of [1, 2]) {
    const request = new Request("https://owtrackers.example/api/data/bootstrap", {
      method: "GET",
      headers: { cookie: `__Host-owtrackers_session=${token}` },
    });
    const response = await worker.fetch(request, testEnv(pendingImports));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "migration_in_progress" });
  }
});
