import assert from "node:assert/strict";
import test from "node:test";
import {
  computeLivePresenceSeconds,
  createEmptyShiftState,
  transitionShiftStatus,
} from "../cloudflare/worker/shift-state";

const now = "2026-12-24T12:00:00.000Z";

test("starts presence and anchors the first shift start", () => {
  const current = createEmptyShiftState("employee-1");
  const next = transitionShiftStatus(current, "present", now);
  assert.equal(next.serviceStatus, "present");
  assert.equal(next.shiftStartTime, now);
  assert.equal(next.shiftEndTime, null);
  assert.equal(next.presenceAnchorAt, now);
  assert.equal(next.presenceSecondsBase, 0);
});

test("closes the live presence interval when pausing and resumes from the accumulated base", () => {
  const current = {
    ...createEmptyShiftState("employee-1"),
    serviceStatus: "present" as const,
    shiftStartTime: "2026-12-24T11:00:00.000Z",
    presenceAnchorAt: "2026-12-24T11:59:30.000Z",
    presenceSecondsBase: 120,
  };
  const paused = transitionShiftStatus(current, "paused", now);
  assert.equal(paused.presenceSecondsBase, 150);
  assert.equal(paused.presenceAnchorAt, null);
  const resumed = transitionShiftStatus(paused, "present", "2026-12-24T12:10:00.000Z");
  assert.equal(resumed.shiftStartTime, current.shiftStartTime);
  assert.equal(resumed.presenceSecondsBase, 150);
  assert.equal(resumed.presenceAnchorAt, "2026-12-24T12:10:00.000Z");
});

test("does not allow marking a shift absent while a timer is active", () => {
  const current = {
    ...createEmptyShiftState("employee-1"),
    serviceStatus: "in_treatment" as const,
    activeTimer: { id: "timer-1", type: "traitement" },
  };
  assert.throws(
    () => transitionShiftStatus(current, "absent", now),
    /ACTIVE_TIMER_MUST_COMPLETE_FIRST/,
  );
});

test("ends presence and records shift end time", () => {
  const current = {
    ...createEmptyShiftState("employee-1"),
    serviceStatus: "present" as const,
    shiftStartTime: "2026-12-24T10:00:00.000Z",
    presenceAnchorAt: "2026-12-24T11:59:00.000Z",
    presenceSecondsBase: 600,
  };
  const ended = transitionShiftStatus(current, "absent", now);
  assert.equal(ended.shiftEndTime, now);
  assert.equal(ended.presenceAnchorAt, null);
  assert.equal(ended.presenceSecondsBase, 660);
});

test("rejects invalid timestamps and statuses", () => {
  const current = createEmptyShiftState("employee-1");
  assert.throws(() => transitionShiftStatus(current, "invalid" as never, now), /INVALID_SHIFT_STATUS/);
  assert.throws(() => transitionShiftStatus(current, "present", "not-a-date"), /INVALID_SHIFT_TRANSITION_TIMESTAMP/);
  assert.equal(computeLivePresenceSeconds(current, Date.parse(now)), 0);
});

test("parses legacy shift payloads with omitted optional counters and timers", async () => {
  const { parseShiftStatePayload } = await import("../cloudflare/worker/shift-state");
  const parsed = parseShiftStatePayload(JSON.stringify({
    userId: "employee-1",
    serviceStatus: "present",
    shiftStartTime: now,
  }), "employee-1");
  assert.equal(parsed.presenceSecondsBase, 0);
  assert.equal(parsed.productiveSecondsBase, 0);
  assert.equal(parsed.activeTimer, null);
  assert.equal(parsed.presenceAnchorAt, null);
});

test("rejects shift payloads owned by another user or with invalid counters", async () => {
  const { parseShiftStatePayload } = await import("../cloudflare/worker/shift-state");
  assert.throws(
    () => parseShiftStatePayload(JSON.stringify({ userId: "other", serviceStatus: "absent" }), "employee-1"),
    /INVALID_SHIFT_STATE/,
  );
  assert.throws(
    () => parseShiftStatePayload(JSON.stringify({
      userId: "employee-1", serviceStatus: "present", presenceSecondsBase: -1,
    }), "employee-1"),
    /INVALID_SHIFT_STATE/,
  );
});
