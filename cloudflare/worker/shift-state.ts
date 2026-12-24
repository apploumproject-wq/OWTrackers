export type ShiftServiceStatus = "present" | "in_treatment" | "paused" | "in_outing" | "absent";

export interface ShiftStateForTransition {
  userId: string;
  serviceStatus: ShiftServiceStatus;
  shiftStartTime: string | null;
  shiftEndTime: string | null;
  presenceSecondsBase: number;
  presenceAnchorAt: string | null;
  productiveSecondsBase: number;
  pauseSecondsBase: number;
  outingSecondsBase: number;
  activeTimer: Record<string, unknown> | null;
}

export function createEmptyShiftState(userId: string): ShiftStateForTransition {
  return {
    userId,
    serviceStatus: "absent",
    shiftStartTime: null,
    shiftEndTime: null,
    presenceSecondsBase: 0,
    presenceAnchorAt: null,
    productiveSecondsBase: 0,
    pauseSecondsBase: 0,
    outingSecondsBase: 0,
    activeTimer: null,
  };
}

export function parseShiftStatePayload(payload: string, userId: string): ShiftStateForTransition {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    throw new Error("INVALID_SHIFT_STATE");
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || value.userId !== userId) {
    throw new Error("INVALID_SHIFT_STATE");
  }
  const statuses: ShiftServiceStatus[] = ["present", "in_treatment", "paused", "in_outing", "absent"];
  const serviceStatus = value.serviceStatus ?? "absent";
  const shiftStartTime = value.shiftStartTime === undefined ? null : value.shiftStartTime;
  const shiftEndTime = value.shiftEndTime === undefined ? null : value.shiftEndTime;
  const presenceAnchorAt = value.presenceAnchorAt === undefined ? null : value.presenceAnchorAt;
  const activeTimer = value.activeTimer === undefined ? null : value.activeTimer;
  const validNullableTime = (time: unknown) => time === null ||
    (typeof time === "string" && Number.isFinite(Date.parse(time)) && new Date(Date.parse(time)).toISOString() === time);
  const counter = (input: unknown) => input === undefined ? 0 : input;
  const presenceSecondsBase = counter(value.presenceSecondsBase);
  const productiveSecondsBase = counter(value.productiveSecondsBase);
  const pauseSecondsBase = counter(value.pauseSecondsBase);
  const outingSecondsBase = counter(value.outingSecondsBase);
  const validCounter = (input: unknown) => Number.isSafeInteger(input) && Number(input) >= 0;
  if (!statuses.includes(serviceStatus as ShiftServiceStatus) ||
      !validNullableTime(shiftStartTime) || !validNullableTime(shiftEndTime) ||
      !validNullableTime(presenceAnchorAt) ||
      !validCounter(presenceSecondsBase) || !validCounter(productiveSecondsBase) ||
      !validCounter(pauseSecondsBase) || !validCounter(outingSecondsBase) ||
      (activeTimer !== null && (!activeTimer || typeof activeTimer !== "object" || Array.isArray(activeTimer)))) {
    throw new Error("INVALID_SHIFT_STATE");
  }
  return {
    userId,
    serviceStatus: serviceStatus as ShiftServiceStatus,
    shiftStartTime: shiftStartTime as string | null,
    shiftEndTime: shiftEndTime as string | null,
    presenceSecondsBase: presenceSecondsBase as number,
    presenceAnchorAt: presenceAnchorAt as string | null,
    productiveSecondsBase: productiveSecondsBase as number,
    pauseSecondsBase: pauseSecondsBase as number,
    outingSecondsBase: outingSecondsBase as number,
    activeTimer: activeTimer as Record<string, unknown> | null,
  };
}

export function computeLivePresenceSeconds(state: ShiftStateForTransition, nowMs: number): number {
  const running = state.serviceStatus === "present" ||
    state.serviceStatus === "in_treatment" || state.serviceStatus === "in_outing";
  if (!running || !state.presenceAnchorAt) return state.presenceSecondsBase;
  const anchorMs = Date.parse(state.presenceAnchorAt);
  if (!Number.isFinite(anchorMs)) throw new Error("INVALID_SHIFT_PRESENCE_ANCHOR");
  return state.presenceSecondsBase + Math.max(0, Math.round((nowMs - anchorMs) / 1000));
}

export function transitionShiftStatus(
  current: ShiftStateForTransition,
  nextStatus: ShiftServiceStatus,
  nowIso: string,
): ShiftStateForTransition {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs) || new Date(nowMs).toISOString() !== nowIso) {
    throw new Error("INVALID_SHIFT_TRANSITION_TIMESTAMP");
  }
  if (!["present", "in_treatment", "paused", "in_outing", "absent"].includes(nextStatus)) {
    throw new Error("INVALID_SHIFT_STATUS");
  }
  if (nextStatus === "absent" && current.activeTimer) {
    throw new Error("ACTIVE_TIMER_MUST_COMPLETE_FIRST");
  }

  const updatedPresenceBase = computeLivePresenceSeconds(current, nowMs);
  const presenceActive = nextStatus === "present" ||
    nextStatus === "in_treatment" || nextStatus === "in_outing";

  return {
    ...current,
    serviceStatus: nextStatus,
    shiftStartTime: presenceActive && !current.shiftStartTime ? nowIso : current.shiftStartTime,
    shiftEndTime: nextStatus === "absent" ? nowIso : null,
    presenceSecondsBase: updatedPresenceBase,
    presenceAnchorAt: presenceActive ? nowIso : null,
  };
}
