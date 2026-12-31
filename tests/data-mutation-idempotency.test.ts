import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalMutationJson,
  digestDataMutationRequest,
  isValidDataMutationOperationId,
  saltedMutationFingerprint,
} from "../cloudflare/worker/data-mutation-idempotency";

test("operation IDs are bounded and use a safe stable character set", () => {
  assert.equal(isValidDataMutationOperationId("operation-123456"), true);
  assert.equal(isValidDataMutationOperationId("short"), false);
  assert.equal(isValidDataMutationOperationId("bad operation id"), false);
  assert.equal(isValidDataMutationOperationId("x".repeat(129)), false);
});

test("canonical mutation JSON ignores object key order but preserves array order", () => {
  assert.equal(
    canonicalMutationJson([{ b: 2, a: 1 }]),
    canonicalMutationJson([{ a: 1, b: 2 }]),
  );
  assert.notEqual(
    canonicalMutationJson([{ id: "one" }, { id: "two" }]),
    canonicalMutationJson([{ id: "two" }, { id: "one" }]),
  );
});

test("request digest is stable for equivalent JSON and changes with content", async () => {
  const first = await digestDataMutationRequest([{ b: 2, a: 1 }]);
  const reordered = await digestDataMutationRequest([{ a: 1, b: 2 }]);
  const changed = await digestDataMutationRequest([{ a: 1, b: 3 }]);
  assert.equal(first, reordered);
  assert.notEqual(first, changed);
  assert.match(first, /^[a-f0-9]{64}$/);
});


test("sensitive request fingerprints are stable and keyed by the Worker secret", async () => {
  const first = await saltedMutationFingerprint("password-value", "actor-123:operation-123456:user-create");
  const retry = await saltedMutationFingerprint("password-value", "actor-123:operation-123456:user-create");
  const otherSalt = await saltedMutationFingerprint("password-value", "actor-123:operation-654321:user-create");
  assert.equal(first, retry);
  assert.notEqual(first, otherSalt);
  await assert.rejects(saltedMutationFingerprint("password-value", "short"), /INVALID_MUTATION_FINGERPRINT_SALT/);
});
