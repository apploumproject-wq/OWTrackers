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
  const validActiveTimer = activeTimer === null || (
    Boolean(activeTimer) && typeof activeTimer === "object" && !Array.isArray(activeTimer) &&
    typeof (activeTimer as Record<string, unknown>).id === "string" &&
    ["traitement", "pause", "sortie"].includes(String((activeTimer as Record<string, unknown>).type)) &&
    validNullableTime((activeTimer as Record<string, unknown>).startedAt)
  );
  if (!statuses.includes(serviceStatus as ShiftServiceStatus) ||
      !validNullableTime(shiftStartTime) || !validNullableTime(shiftEndTime) ||
      !validNullableTime(presenceAnchorAt) ||
      !validCounter(presenceSecondsBase) || !validCounter(productiveSecondsBase) ||
      !validCounter(pauseSecondsBase) || !validCounter(outingSecondsBase) ||
      !validActiveTimer) {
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

export function applyActiveTimerPatch(
  current: ShiftStateForTransition,
  patch: Record<string, unknown>,
): ShiftStateForTransition {
  const active = current.activeTimer;
  if (!active) throw new Error("NO_ACTIVE_TIMER");
  const allowedKeys = new Set([
    "taskId", "taskTitle", "companyId", "clientName", "dossierRef", "notes",
    "receptionChannel", "receptionDateTime", "recipientEmail", "teamsRequesterName",
    "customReason", "customResponses",
  ]);
  if (Object.keys(patch).some((key) => !allowedKeys.has(key))) {
    throw new Error("UNSUPPORTED_TIMER_FIELD");
  }
  const next: Record<string, unknown> = { ...active };
  const setText = (key: string, max: number) => {
    if (patch[key] === undefined) return;
    if (typeof patch[key] !== "string" || patch[key].length > max) throw new Error("INVALID_TIMER_FIELD");
    next[key] = patch[key].trim();
  };

  setText("dossierRef", 128);
  setText("notes", 2000);
  setText("receptionDateTime", 40);
  setText("teamsRequesterName", 200);

  if (patch.receptionChannel !== undefined) {
    if (patch.receptionChannel !== "Mail" && patch.receptionChannel !== "Teams") {
      throw new Error("INVALID_RECEPTION_CHANNEL");
    }
    next.receptionChannel = patch.receptionChannel;
  }
  if (patch.recipientEmail !== undefined) {
    if (typeof patch.recipientEmail !== "string" || patch.recipientEmail.length > 254) {
      throw new Error("INVALID_RECIPIENT_EMAIL");
    }
    const email = patch.recipientEmail.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("INVALID_RECIPIENT_EMAIL");
    next.recipientEmail = email;
  }

  if (active.type === "traitement") {
    const taskSnapshot = Array.isArray(active.projectTasksSnapshot) ? active.projectTasksSnapshot : [];
    const companySnapshot = Array.isArray(active.projectCompaniesSnapshot) ? active.projectCompaniesSnapshot : [];
    if (patch.taskId !== undefined && typeof patch.taskId !== "string") throw new Error("INVALID_TIMER_TASK");
    if (patch.companyId !== undefined && typeof patch.companyId !== "string") throw new Error("INVALID_TIMER_COMPANY");
    const taskId = patch.taskId === undefined ? active.taskId : patch.taskId;
    const companyId = patch.companyId === undefined ? active.companyId : patch.companyId;
    if (taskSnapshot.length > 0) {
      if (typeof taskId !== "string" || !taskId) {
        if (patch.taskTitle !== undefined && patch.taskTitle !== "") throw new Error("INVALID_TIMER_TASK");
        if (patch.taskId !== undefined) {
          next.taskId = "";
          next.taskTitle = "";
        }
      } else {
        const matched = taskSnapshot.find((item) => item && typeof item === "object" &&
          (item as Record<string, unknown>).id === taskId) as Record<string, unknown> | undefined;
        if (!matched || typeof matched.name !== "string") throw new Error("INVALID_TIMER_TASK");
        if (patch.taskTitle !== undefined && patch.taskTitle !== matched.name) throw new Error("INVALID_TIMER_TASK");
        next.taskId = taskId;
        next.taskTitle = matched.name;
      }
    } else {
      if (patch.taskId !== undefined || patch.taskTitle !== undefined) throw new Error("UNEXPECTED_TIMER_TASK");
    }
    if (companySnapshot.length > 0) {
      if (typeof companyId !== "string" || !companyId) {
        if (patch.clientName !== undefined && patch.clientName !== "") throw new Error("INVALID_TIMER_COMPANY");
        if (patch.companyId !== undefined) {
          next.companyId = "";
          next.clientName = "";
        }
      } else {
        const matched = companySnapshot.find((item) => item && typeof item === "object" &&
          (item as Record<string, unknown>).id === companyId) as Record<string, unknown> | undefined;
        if (!matched || typeof matched.name !== "string") throw new Error("INVALID_TIMER_COMPANY");
        if (patch.clientName !== undefined && patch.clientName !== matched.name) throw new Error("INVALID_TIMER_COMPANY");
        next.companyId = companyId;
        next.clientName = matched.name;
      }
    } else {
      if (patch.companyId !== undefined || patch.clientName !== undefined) throw new Error("UNEXPECTED_TIMER_COMPANY");
    }
  } else {
    setText("taskId", 128);
    setText("taskTitle", 200);
    setText("companyId", 128);
    setText("clientName", 200);
  }

  if (patch.customReason !== undefined) {
    if (active.type !== "sortie" || active.outingReason !== "autre" ||
        typeof patch.customReason !== "string" || patch.customReason.length > 500) {
      throw new Error("INVALID_OUTING_CUSTOM_REASON");
    }
    next.customReason = patch.customReason.trim();
  }

  if (patch.customResponses !== undefined) {
    if (active.type !== "traitement" || !patch.customResponses ||
        typeof patch.customResponses !== "object" || Array.isArray(patch.customResponses)) {
      throw new Error("INVALID_CUSTOM_RESPONSES");
    }
    const fields = Array.isArray(active.formFieldsSnapshot) ? active.formFieldsSnapshot : [];
    const activeFields = fields.filter((field) => field && typeof field === "object" &&
      (field as Record<string, unknown>).active === true);
    if (activeFields.some((field) => typeof (field as Record<string, unknown>).id !== "string")) {
      throw new Error("INVALID_CUSTOM_RESPONSE_FIELD");
    }
    const fieldById = new Map(activeFields.map((field) => [
      String((field as Record<string, unknown>).id),
      field as Record<string, unknown>,
    ]));
    const existingResponses = active.customResponses ?? {};
    if (!existingResponses || typeof existingResponses !== "object" || Array.isArray(existingResponses)) {
      throw new Error("INVALID_CUSTOM_RESPONSES");
    }
    const merged = { ...(existingResponses as Record<string, unknown>) };
    for (const [fieldId, value] of Object.entries(patch.customResponses as Record<string, unknown>)) {
      const field = fieldById.get(fieldId);
      if (!field) throw new Error("INVALID_CUSTOM_RESPONSE_FIELD");
      if (field.type === "checkbox") {
        if (!Array.isArray(value) || value.length > 50 ||
            value.some((item) => typeof item !== "string" || item.length > 200)) {
          throw new Error("INVALID_CUSTOM_RESPONSE_VALUE");
        }
        const options = Array.isArray(field.options) ? field.options : [];
        const cleaned = value.map((item) => String(item).trim()).filter(Boolean);
        if (options.length && cleaned.some((item) => !options.includes(item))) {
          throw new Error("INVALID_CUSTOM_RESPONSE_OPTION");
        }
        merged[fieldId] = cleaned;
      } else {
        if (typeof value !== "string" || value.length > 2000) throw new Error("INVALID_CUSTOM_RESPONSE_VALUE");
        const cleaned = value.trim();
        if (["select", "radio"].includes(String(field.type))) {
          const options = Array.isArray(field.options) ? field.options : [];
          if (options.length && cleaned && !options.includes(cleaned)) throw new Error("INVALID_CUSTOM_RESPONSE_OPTION");
        }
        merged[fieldId] = cleaned;
      }
    }
    next.customResponses = merged;
  }

  return { ...current, activeTimer: next };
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
