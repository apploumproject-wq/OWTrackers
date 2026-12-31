import assert from "node:assert/strict";
import test from "node:test";
import { createAuditService } from "../src/services/auditService";

test("audit service delegates audit-log reads to its adapter", () => {
  const records = [{ id: "audit-1" }];
  let reads = 0;
  const service = createAuditService({
    getAuditLogs() {
      reads += 1;
      return records as never;
    },
  });

  assert.equal(service.getLogs(), records);
  assert.equal(service.getLogs(), records);
  assert.equal(reads, 2);
});
