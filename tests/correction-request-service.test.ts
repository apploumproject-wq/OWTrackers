import assert from "node:assert/strict";
import test from "node:test";
import { createCorrectionRequestService } from "../src/services/correctionRequestService";

test("correction-request service delegates reads and manager review", () => {
  const requests = [{ id: "correction-1", status: "en_attente" }];
  const reviewed = [{ id: "correction-1", status: "approuvee" }];
  const calls: string[] = [];
  const adapter = {
    getCorrectionRequests() { calls.push("read"); return requests; },
    reviewCorrectionRequest(id: string, decision: string, reviewer: unknown) {
      calls.push(`review:${id}:${decision}`);
      return reviewed;
    },
  };
  const service = createCorrectionRequestService(adapter as never);
  assert.deepEqual(service.getRequests(), requests);
  assert.deepEqual(service.review("correction-1" as never, "approuvee" as never, {} as never), reviewed);
  assert.deepEqual(calls, ["read", "review:correction-1:approuvee"]);
});
