import { computeLivePresenceSeconds, type ShiftStateForTransition } from "./shift-state";

export interface CompletionActor {
  id: string;
  fullName: string;
  profile: Record<string, unknown>;
}

export interface CompletedShiftActivityPlan {
  activity: Record<string, unknown>;
  qualityRecord: Record<string, unknown> | null;
  shiftState: ShiftStateForTransition;
  dossiersToday: number;
}

function text(value: unknown, max = 2000): string {
  if (typeof value !== "string" || value.length > max) throw new Error("INVALID_TIMER_COMPLETION_FIELD");
  return value.trim();
}

function validOptions(field: Record<string, unknown>, value: string): boolean {
  const options = Array.isArray(field.options) ? field.options : [];
  return options.length === 0 || options.includes(value);
}

function cleanTreatmentResponses(active: Record<string, unknown>): {
  fields: Record<string, unknown>[];
  responses: Record<string, unknown>;
} {
  const snapshot = Array.isArray(active.formFieldsSnapshot) ? active.formFieldsSnapshot : [];
  const fields = snapshot.filter((field) => field && typeof field === "object" &&
    !Array.isArray(field) && (field as Record<string, unknown>).active === true) as Record<string, unknown>[];
  const raw = active.customResponses ?? {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("INVALID_CUSTOM_RESPONSES");
  const source = raw as Record<string, unknown>;
  const responses: Record<string, unknown> = {};
  for (const field of fields) {
    if (typeof field.id !== "string" || !field.id) throw new Error("INVALID_PUBLISHED_FORM_FIELD");
    const value = source[field.id];
    if (field.type === "checkbox") {
      const selected = value === undefined ? [] : value;
      if (!Array.isArray(selected) || selected.length > 50 ||
          selected.some((item) => typeof item !== "string" || item.length > 200)) {
        throw new Error("INVALID_CUSTOM_RESPONSE_VALUE");
      }
      const cleaned = selected.map((item) => String(item).trim()).filter(Boolean);
      if (field.required === true && cleaned.length === 0) throw new Error("REQUIRED_FORM_FIELD");
      if (cleaned.some((item) => !validOptions(field, item))) throw new Error("INVALID_CUSTOM_RESPONSE_OPTION");
      if (cleaned.length) responses[field.id] = cleaned;
    } else {
      const cleaned = value === undefined || value === null ? "" : text(value, 2000);
      if (field.required === true && !cleaned) throw new Error("REQUIRED_FORM_FIELD");
      if (["select", "radio"].includes(String(field.type)) && cleaned && !validOptions(field, cleaned)) {
        throw new Error("INVALID_CUSTOM_RESPONSE_OPTION");
      }
      if (cleaned) responses[field.id] = cleaned;
    }
  }
  return { fields, responses };
}

export function completeActiveShiftTimer(
  current: ShiftStateForTransition,
  actor: CompletionActor,
  endedAt: string,
  existingDossiersToday: number,
  qualityRecordId: string,
): CompletedShiftActivityPlan {
  const active = current.activeTimer;
  if (!active) throw new Error("NO_ACTIVE_TIMER");
  const endedAtMs = Date.parse(endedAt);
  const startedAt = active.startedAt;
  const startedAtMs = typeof startedAt === "string" ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(endedAtMs) || new Date(endedAtMs).toISOString() !== endedAt ||
      !Number.isFinite(startedAtMs) || new Date(startedAtMs).toISOString() !== startedAt ||
      startedAtMs > endedAtMs || typeof active.id !== "string" || !active.id) {
    throw new Error("INVALID_TIMER_TIME_RANGE");
  }
  const durationSeconds = Math.max(1, Math.round((endedAtMs - startedAtMs) / 1000));
  const type = active.type;
  if (!["traitement", "pause", "sortie"].includes(String(type))) throw new Error("INVALID_TIMER_TYPE");

  let projectId = "";
  let projectName = "";
  let formVersionId = "";
  let formVersionNumber: number | undefined;
  let formFieldsSnapshot: Record<string, unknown>[] | undefined;
  let customResponses: Record<string, unknown> | undefined;
  let taskId = "";
  let taskTitle = "";
  let companyId = "";
  let clientName = "Interne";
  let dossierRef = "";
  let notes: string | undefined;
  let receptionChannel: string | undefined;
  let receptionDateTime: string | undefined;
  let recipientEmail: string | undefined;
  let teamsRequesterName: string | undefined;
  let pauseSlot: string | undefined;
  let allowedDurationMinutes: number | undefined;
  let overtimeSeconds = 0;
  let outingReason: string | undefined;
  let customReason: string | undefined;
  let authorizationStatus: string | undefined;
  let authorizationRequestId: string | undefined;
  let qualityRecord: Record<string, unknown> | null = null;

  if (type === "traitement") {
    if (typeof active.projectId !== "string" || !active.projectId ||
        typeof active.projectName !== "string" ||
        typeof active.formVersionId !== "string" || !active.formVersionId ||
        !Number.isSafeInteger(active.formVersionNumber)) {
      throw new Error("INVALID_TREATMENT_SNAPSHOT");
    }
    const responsePlan = cleanTreatmentResponses(active);
    const tasks = Array.isArray(active.projectTasksSnapshot) ? active.projectTasksSnapshot : [];
    const companies = Array.isArray(active.projectCompaniesSnapshot) ? active.projectCompaniesSnapshot : [];
    const matchedTask = tasks.length
      ? tasks.find((item) => item && typeof item === "object" && (item as Record<string, unknown>).id === active.taskId) as Record<string, unknown> | undefined
      : undefined;
    const matchedCompany = companies.length
      ? companies.find((item) => item && typeof item === "object" && (item as Record<string, unknown>).id === active.companyId) as Record<string, unknown> | undefined
      : undefined;
    if (tasks.length && (!matchedTask || typeof matchedTask.name !== "string")) throw new Error("TREATMENT_TASK_REQUIRED");
    if (companies.length && (!matchedCompany || typeof matchedCompany.name !== "string")) throw new Error("TREATMENT_COMPANY_REQUIRED");
    if (responsePlan.fields.length === 0 && tasks.length === 0 && companies.length === 0) {
      throw new Error("TREATMENT_FORM_EMPTY");
    }
    projectId = active.projectId;
    projectName = active.projectName;
    formVersionId = active.formVersionId;
    formVersionNumber = Number(active.formVersionNumber);
    formFieldsSnapshot = responsePlan.fields;
    customResponses = responsePlan.responses;
    taskId = matchedTask ? String(matchedTask.id) : "";
    taskTitle = matchedTask ? String(matchedTask.name) : "";
    companyId = matchedCompany ? String(matchedCompany.id) : "";
    clientName = matchedCompany ? String(matchedCompany.name) : "";
    receptionChannel = active.receptionChannel === "Mail" || active.receptionChannel === "Teams"
      ? active.receptionChannel : undefined;
    receptionDateTime = typeof active.receptionDateTime === "string" ? active.receptionDateTime : undefined;
    recipientEmail = typeof active.recipientEmail === "string" ? active.recipientEmail : undefined;
    teamsRequesterName = typeof active.teamsRequesterName === "string" ? active.teamsRequesterName : undefined;
    qualityRecord = {
      id: qualityRecordId,
      activityId: active.id,
      dossierRef: "",
      employeeId: actor.id,
      employeeName: actor.fullName,
      teamId: typeof actor.profile.teamId === "string" ? actor.profile.teamId : "",
      companyId,
      companyName: clientName,
      taskId,
      taskName: taskTitle,
      projectId,
      projectName,
      formVersionId,
      formVersionNumber,
      formFieldsSnapshot,
      customResponses,
      treatedAt: endedAt,
      durationSeconds,
      receptionChannel: receptionChannel ?? "",
      status: "en_attente",
      criteriaResults: [],
      observations: "",
    };
  } else if (type === "pause") {
    const slot = active.pauseSlot;
    if (slot !== undefined && !["pause_matin", "pause_apres_midi", "pause_dejeuner"].includes(String(slot))) {
      throw new Error("INVALID_PAUSE_SLOT");
    }
    pauseSlot = typeof slot === "string" ? slot : undefined;
    const allowed = Number(active.allowedDurationMinutes ?? 0);
    if (!Number.isSafeInteger(allowed) || allowed < 0 || allowed > 240) throw new Error("INVALID_PAUSE_DURATION");
    allowedDurationMinutes = allowed;
    overtimeSeconds = allowed > 0 ? Math.max(0, durationSeconds - allowed * 60) : 0;
    taskTitle = text(active.taskTitle ?? "Pause", 200);
    clientName = text(active.clientName ?? "Interne", 200) || "Interne";
    dossierRef = text(active.dossierRef ?? (pauseSlot ?? "PAUSE").toUpperCase(), 128);
    notes = text(active.notes ?? "", 2000);
  } else {
    const reason = active.outingReason;
    if (typeof reason !== "string" ||
        !["sortie_medecin", "sortie_personnelle", "reunion", "probleme_connexion", "probleme_technique", "autre"].includes(reason)) {
      throw new Error("INVALID_OUTING_REASON");
    }
    outingReason = reason;
    customReason = text(active.customReason ?? "", 500);
    if (reason === "autre" && !customReason) throw new Error("OUTING_CUSTOM_REASON_REQUIRED");
    authorizationStatus = typeof active.authorizationStatus === "string" ? active.authorizationStatus : "non_requise";
    if (!["non_requise", "en_attente", "approuvee"].includes(authorizationStatus)) {
      throw new Error("INVALID_OUTING_AUTHORIZATION_STATUS");
    }
    authorizationRequestId = typeof active.authorizationRequestId === "string" ? active.authorizationRequestId : undefined;
    taskTitle = reason === "autre" ? `Autre : ${customReason}` : text(active.taskTitle ?? "Sortie", 200);
    clientName = text(active.clientName ?? "Interne", 200) || "Interne";
    dossierRef = text(active.dossierRef ?? `SORTIE-${String(endedAtMs).slice(-5)}`, 128);
    notes = text(active.notes ?? "", 2000);
  }

  const activity: Record<string, unknown> = {
    id: active.id,
    userId: actor.id,
    type,
    projectId: projectId || undefined,
    projectName: projectName || undefined,
    formVersionId: formVersionId || undefined,
    formVersionNumber,
    formFieldsSnapshot,
    customResponses,
    taskId,
    taskTitle,
    companyId,
    clientName,
    dossierRef,
    startedAt,
    endedAt,
    durationSeconds,
    status: type === "traitement" ? "en_controle" : "termine",
    syncStatus: "synchronise",
    notes,
    receptionChannel,
    receptionDateTime,
    recipientEmail,
    teamsRequesterName,
    pauseSlot,
    allowedDurationMinutes,
    overtimeSeconds: type === "pause" ? overtimeSeconds : undefined,
    outingReason,
    customReason,
    authorizationStatus,
    authorizationRequestId,
  };

  const shiftState: ShiftStateForTransition = {
    ...current,
    serviceStatus: "present",
    shiftStartTime: current.shiftStartTime ?? startedAt,
    shiftEndTime: null,
    presenceSecondsBase: computeLivePresenceSeconds(current, endedAtMs),
    presenceAnchorAt: endedAt,
    productiveSecondsBase: current.productiveSecondsBase + (type === "traitement" ? durationSeconds : 0),
    pauseSecondsBase: current.pauseSecondsBase + (type === "pause" ? durationSeconds : 0),
    outingSecondsBase: current.outingSecondsBase + (type === "sortie" ? durationSeconds : 0),
    activeTimer: null,
  };
  return {
    activity,
    qualityRecord,
    shiftState,
    dossiersToday: existingDossiersToday + (type === "traitement" ? 1 : 0),
  };
}
