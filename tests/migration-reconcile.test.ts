import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAccountReconciliationPlan,
  type DestinationMigrationAccount,
  type SourceMigrationAccount,
} from "../cloudflare/worker/migration-reconcile";

const destination: DestinationMigrationAccount[] = [
  { id: "cloud-admin", username: "cloudadmin", matricule: null, email: "admin@example.test", role: "admin", isPrimaryAdmin: true },
  { id: "cloud-employee-1", username: "agent.one", matricule: "AG-001", email: "one@example.test", role: "employee", isPrimaryAdmin: false },
];

const sourceAdmin: SourceMigrationAccount = {
  id: "local-admin", username: "oldadmin", email: "oldadmin@example.test",
  fullName: "Local Admin", role: "admin", isPrimaryAdmin: true, passwordHash: "a".repeat(32) + "$" + "b".repeat(64),
};

test("primary administrator is mapped only as a confirmation candidate and keeps destination credentials", () => {
  const plan = buildAccountReconciliationPlan([sourceAdmin], destination);
  assert.equal(plan.safeToPrepare, false);
  assert.equal(plan.requiresPrimaryAdminConfirmation, true);
  assert.equal(plan.primaryAdminTargetId, "cloud-admin");
  assert.equal(plan.items[0].status, "primary_admin_confirmation_required");
  assert.equal(plan.items[0].passwordStrategy, "preserve_destination");
});

test("unique matching identifiers map an existing account without importing its password", () => {
  const source: SourceMigrationAccount = {
    id: "local-emp-1", username: "agent.one", matricule: "AG-001",
    email: "one@example.test", role: "employee", passwordHash: "a".repeat(32) + "$" + "b".repeat(64),
  };
  const plan = buildAccountReconciliationPlan([sourceAdmin, source], destination);
  assert.equal(plan.items[1].status, "match_existing");
  assert.equal(plan.items[1].targetUserId, "cloud-employee-1");
  assert.equal(plan.items[1].passwordStrategy, "preserve_destination");
});

test("a new account retains its legacy password hash for login-time upgrade", () => {
  const source: SourceMigrationAccount = {
    id: "local-emp-2", username: "agent.two", matricule: "AG-002",
    email: "two@example.test", role: "employee", passwordHash: "c".repeat(32) + "$" + "d".repeat(64),
  };
  const plan = buildAccountReconciliationPlan([sourceAdmin, source], destination);
  assert.equal(plan.items[1].status, "create_new");
  assert.equal(plan.items[1].passwordStrategy, "import_legacy_hash");
});

test("a missing password hash requires a reset instead of inventing credentials", () => {
  const source: SourceMigrationAccount = {
    id: "local-emp-2", username: "agent.two", matricule: "AG-002",
    email: "two@example.test", role: "employee",
  };
  const plan = buildAccountReconciliationPlan([sourceAdmin, source], destination);
  assert.equal(plan.items[1].passwordStrategy, "reset_required");
  assert.equal(plan.safeToPrepare, false);
});

test("identifier matches to multiple destination users fail closed", () => {
  const targets = [...destination, {
    id: "cloud-employee-2", username: "different", matricule: "AG-001",
    email: "different@example.test", role: "employee", isPrimaryAdmin: false,
  }];
  const source: SourceMigrationAccount = {
    id: "local-emp-1", username: "agent.one", matricule: "AG-001",
    email: "one@example.test", role: "employee",
  };
  const plan = buildAccountReconciliationPlan([sourceAdmin, source], targets);
  assert.equal(plan.items[1].status, "conflict");
  assert.equal(plan.safeToPrepare, false);
});

test("cross-field identifier collisions fail closed instead of creating a duplicate account", () => {
  const targets = [...destination, {
    id: "cloud-employee-2", username: "other", matricule: null,
    email: "two@example.test", role: "employee", isPrimaryAdmin: false,
  }];
  const source: SourceMigrationAccount = {
    id: "local-emp-2", username: "two@example.test", matricule: "AG-002",
    email: "agent.two@example.test", role: "employee",
  };
  const plan = buildAccountReconciliationPlan([sourceAdmin, source], targets);
  assert.equal(plan.items[1].status, "conflict");
  assert.ok(plan.errors.includes("ACCOUNT_CROSS_FIELD_IDENTIFIER_COLLISION:local-emp-2"));
});

test("a role mismatch is a conflict and is never silently reconciled", () => {
  const source: SourceMigrationAccount = {
    id: "local-emp-1", username: "agent.one", matricule: "AG-001",
    email: "one@example.test", role: "supervisor",
  };
  const plan = buildAccountReconciliationPlan([sourceAdmin, source], destination);
  assert.equal(plan.items[1].status, "conflict");
  assert.ok(plan.errors.includes("ACCOUNT_ROLE_MISMATCH:local-emp-1"));
});

test("duplicate source identifiers and a missing destination primary admin block preparation", () => {
  const source: SourceMigrationAccount[] = [
    sourceAdmin,
    { id: "a", username: "same", role: "employee" },
    { id: "b", username: "same", role: "employee" },
  ];
  const plan = buildAccountReconciliationPlan(source, destination.filter((user) => !user.isPrimaryAdmin));
  assert.equal(plan.safeToPrepare, false);
  assert.ok(plan.errors.some((error) => error.startsWith("SOURCE_IDENTIFIER_DUPLICATE:")));
  assert.ok(plan.errors.includes("DESTINATION_PRIMARY_ADMIN_MISSING"));
});


test("cross-field collisions between source accounts are rejected", () => {
  const plan = buildAccountReconciliationPlan([
    sourceAdmin,
    { id: "source-a", username: "shared-id", role: "employee", passwordHash: "a".repeat(32) + "$" + "b".repeat(64) },
    { id: "source-b", email: "shared-id", role: "employee", passwordHash: "c".repeat(32) + "$" + "d".repeat(64) },
  ], destination);
  assert.equal(plan.safeToPrepare, false);
  assert.ok(plan.errors.includes("SOURCE_CROSS_FIELD_IDENTIFIER_COLLISION:shared-id"));
});

test("rejects malformed PBKDF2 salt and digest instead of treating the account as importable", () => {
  const source: SourceMigrationAccount = {
    id: "local-emp-2", username: "agent.two", matricule: "AG-002",
    email: "two@example.test", role: "employee",
    passwordHash: "pbkdf2$310000$not-a-valid-salt$not-a-valid-digest",
  };
  const plan = buildAccountReconciliationPlan([sourceAdmin, source], destination);
  assert.equal(plan.items[1].status, "create_new");
  assert.equal(plan.items[1].passwordStrategy, "reset_required");
  assert.ok(plan.warnings.includes("PASSWORD_HASH_UNRECOGNIZED:local-emp-2"));
  assert.equal(plan.safeToPrepare, false);
});
