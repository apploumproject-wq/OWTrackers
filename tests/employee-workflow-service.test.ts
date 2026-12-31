import assert from "node:assert/strict";
import test from "node:test";
import { createEmployeeWorkflowService } from "../src/services/employeeWorkflowService";

test("employee workflow service delegates all employee commands to its adapter", () => {
  const calls: string[] = [];
  const adapter = {
    transitionServiceStatus: (...args: unknown[]) => { calls.push("transitionServiceStatus"); return args; },
    startTreatmentSession: (...args: unknown[]) => { calls.push("startTreatmentSession"); return args; },
    startPauseSession: (...args: unknown[]) => { calls.push("startPauseSession"); return args; },
    startOutingSession: (...args: unknown[]) => { calls.push("startOutingSession"); return args; },
    updateActiveTimerFields: (...args: unknown[]) => { calls.push("updateActiveTimerFields"); return args; },
    completeTimerSession: (...args: unknown[]) => { calls.push("completeTimerSession"); return args; },
    createOutingRequest: (...args: unknown[]) => { calls.push("createOutingRequest"); return args; },
    createCorrectionRequest: (...args: unknown[]) => { calls.push("createCorrectionRequest"); return args; },
    syncPendingActivitiesForUser: (...args: unknown[]) => { calls.push("syncPendingActivitiesForUser"); return args; },
  };
  const service = createEmployeeWorkflowService(adapter as never);

  assert.deepEqual(service.transitionServiceStatus("u1", "present" as never), ["u1", "present"]);
  assert.deepEqual(service.startTreatmentSession("u1", "p1"), ["u1", "p1"]);
  assert.deepEqual(service.startPauseSession("u1", "pause" as never), ["u1", "pause"]);
  assert.deepEqual(service.startOutingSession("u1", "reason" as never, null), ["u1", "reason", null]);
  assert.deepEqual(service.updateActiveTimerFields("u1", { notes: "test" }), ["u1", { notes: "test" }]);
  assert.deepEqual(service.completeTimerSession("u1", {} as never), ["u1", {}]);
  assert.deepEqual(service.createOutingRequest({} as never), [{}]);
  assert.deepEqual(service.createCorrectionRequest({} as never), [{}]);
  assert.deepEqual(service.syncPendingActivitiesForUser("u1"), ["u1"]);
  assert.deepEqual(calls, [
    "transitionServiceStatus",
    "startTreatmentSession",
    "startPauseSession",
    "startOutingSession",
    "updateActiveTimerFields",
    "completeTimerSession",
    "createOutingRequest",
    "createCorrectionRequest",
    "syncPendingActivitiesForUser",
  ]);
});
