import assert from "node:assert/strict";
import test from "node:test";
import { createOutingService } from "../src/services/outingService";

test("outing service delegates request reads and review decisions", () => {
  const requests = [{ id: "outing-1", status: "en_attente" }];
  const reviewed = [{ id: "outing-1", status: "approuvee" }];
  const calls: string[] = [];
  const adapter = {
    getOutingRequests() {
      calls.push("read");
      return requests;
    },
    reviewOutingRequest(id: string, decision: string, reviewer: unknown) {
      calls.push(`review:${id}:${decision}`);
      return reviewed;
    },
  };
  const service = createOutingService(adapter as never);
  assert.deepEqual(service.getRequests(), requests);
  assert.deepEqual(service.review("outing-1", "approuvee" as never, {} as never), reviewed);
  assert.deepEqual(calls, ["read", "review:outing-1:approuvee"]);
});
