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
