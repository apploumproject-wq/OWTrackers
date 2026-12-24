import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalMutationJson,
  digestDataMutationRequest,
  isValidDataMutationOperationId,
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
