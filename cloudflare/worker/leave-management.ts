export type LeaveStatus = "en_attente" | "valide" | "refuse";
export type LeaveActorRole = "admin" | "manager" | "supervisor" | "employee";

export interface LeaveAccountScope {
  id: string;
  role: LeaveActorRole;
  matricule: string | null;
  fullName: string;
  profile: Record<string, unknown>;
}

export interface LeaveTeamScope {
  id: string;
  supervisorId: string | null;
}

export interface LeavePeriodInput {
  startDate: unknown;
  endDate: unknown;
  startTime: unknown;
  endTime: unknown;
  motif?: unknown;
  status?: unknown;
}

export interface NormalizedLeavePeriod {
  startDate: string;
  endDate: string;
  startTime: string;
  endTime: string;
  motif?: string;
  status: LeaveStatus;
}

export interface LeaveRecordShape extends Record<string, unknown> {
  id: string;
  employeeId: string;
  startDate: string;
  endDate: string;
  startTime: string;
  endTime: string;
  status: LeaveStatus;
  history: Array<Record<string, unknown>>;
}

const STATUS_LABELS: Record<LeaveStatus, string> = {
  en_attente: "En attente",
  valide: "Validé",
  refuse: "Refusé",
};

export function canManageLeaveTarget(
  actor: LeaveAccountScope,
  target: LeaveAccountScope,
  accounts: readonly LeaveAccountScope[],
  teams: readonly LeaveTeamScope[],
  hasManageLeavesPermission: boolean,
): boolean {
  if (actor.role === "admin" || actor.role === "manager") {
    return target.role !== "admin" && Boolean(target.matricule?.trim());
  }
  if (actor.role !== "supervisor" || !hasManageLeavesPermission || target.role !== "employee") return false;
  const supervisorTeamIds = [...new Set([
    typeof actor.profile.teamId === "string" ? actor.profile.teamId : "",
    ...teams.filter((team) => team.supervisorId === actor.id).map((team) => team.id),
  ].filter(Boolean))];
  const hasExplicitScope = supervisorTeamIds.length > 0 ||
    accounts.some((account) => account.profile.supervisorId === actor.id);
  if (!hasExplicitScope) return true;
  const targetTeamId = typeof target.profile.teamId === "string" ? target.profile.teamId : "";
  return supervisorTeamIds.includes(targetTeamId) || target.profile.supervisorId === actor.id;
}

function validYmd(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validHHmm(value: unknown): value is string {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function normalizeLeavePeriod(input: LeavePeriodInput, fallbackStatus: LeaveStatus = "en_attente"): NormalizedLeavePeriod {
  if (!validYmd(input.startDate) || !validYmd(input.endDate)) throw new Error("INVALID_LEAVE_DATE");
  if (input.endDate < input.startDate) throw new Error("LEAVE_END_BEFORE_START");
  if (!validHHmm(input.startTime) || !validHHmm(input.endTime)) throw new Error("INVALID_LEAVE_TIME");
  if (input.endTime <= input.startTime) throw new Error("LEAVE_END_TIME_BEFORE_START");
  const motif = typeof input.motif === "string" ? input.motif.trim() : "";
  if (motif.length > 1000) throw new Error("INVALID_LEAVE_MOTIF");
  const status = input.status === "valide" || input.status === "refuse" || input.status === "en_attente"
    ? input.status : fallbackStatus;
  return {
    startDate: input.startDate,
    endDate: input.endDate,
    startTime: input.startTime,
    endTime: input.endTime,
    motif: motif || undefined,
    status,
  };
}

export function hasApprovedLeaveConflict(
  leaves: readonly LeaveRecordShape[],
  employeeId: string,
  period: NormalizedLeavePeriod,
  exceptLeaveId?: string,
): boolean {
  return leaves.some((leave) =>
    leave.id !== exceptLeaveId &&
    leave.status === "valide" &&
    leave.employeeId === employeeId &&
    leave.startDate <= period.endDate &&
    period.startDate <= leave.endDate &&
    leave.startTime < period.endTime &&
    period.startTime < leave.endTime
  );
}

function formatYmdFr(value: string): string {
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

function periodLabel(period: Pick<NormalizedLeavePeriod, "startDate" | "endDate" | "startTime" | "endTime">): string {
  return period.startDate === period.endDate
    ? `${formatYmdFr(period.startDate)} (${period.startTime}–${period.endTime})`
    : `${formatYmdFr(period.startDate)} → ${formatYmdFr(period.endDate)} (${period.startTime}–${period.endTime})`;
}

export function buildCreatedLeaveRecord(
  actor: LeaveAccountScope,
  target: LeaveAccountScope,
  period: NormalizedLeavePeriod,
  now: string,
  leaveId: string,
  traceId: string,
): LeaveRecordShape {
  const trace = {
    id: traceId,
    action: "creation",
    actorId: actor.id,
    actorName: actor.fullName,
    actorRole: actor.role,
    timestamp: now,
    newStatus: period.status,
    details: `Demande enregistrée (${STATUS_LABELS[period.status]}) : ${periodLabel(period)}${period.motif ? ` · Motif : ${period.motif}` : ""}`,
  };
  return {
    id: leaveId,
    employeeId: target.id,
    employeeNameSnapshot: target.fullName,
    employeeMatriculeSnapshot: target.matricule ?? "",
    startDate: period.startDate,
    endDate: period.endDate,
    startTime: period.startTime,
    endTime: period.endTime,
    ...(period.motif ? { motif: period.motif } : {}),
    status: period.status,
    createdById: actor.id,
    createdByName: actor.fullName,
    createdByRole: actor.role,
    createdAt: now,
    ...(period.status === "valide" ? { validatedAt: now } : {}),
    history: [trace],
  };
}

export function buildUpdatedLeaveRecord(
  existing: LeaveRecordShape,
  actor: LeaveAccountScope,
  period: NormalizedLeavePeriod,
  now: string,
  traceId: string,
): LeaveRecordShape {
  const previousLabel = periodLabel(existing);
  const nextLabel = periodLabel(period);
  const statusChanged = existing.status !== period.status;
  const fieldsChanged =
    existing.startDate !== period.startDate ||
    existing.endDate !== period.endDate ||
    existing.startTime !== period.startTime ||
    existing.endTime !== period.endTime ||
    String(existing.motif ?? "") !== String(period.motif ?? "");
  const details: string[] = [];
  if (statusChanged) details.push(`Statut : ${STATUS_LABELS[existing.status]} → ${STATUS_LABELS[period.status]}`);
  if (existing.startDate !== period.startDate || existing.endDate !== period.endDate ||
      existing.startTime !== period.startTime || existing.endTime !== period.endTime) {
    details.push(`Période : ${previousLabel} → ${nextLabel}`);
  }
  if (String(existing.motif ?? "") !== String(period.motif ?? "")) {
    details.push(`Motif : ${period.motif ?? "Aucun"}`);
  }
  if (details.length === 0) details.push(`Enregistré (${STATUS_LABELS[period.status]})`);
  const trace = {
    id: traceId,
    action: statusChanged && !fieldsChanged ? "statut" : "modification",
    actorId: actor.id,
    actorName: actor.fullName,
    actorRole: actor.role,
    timestamp: now,
    oldStatus: existing.status,
    newStatus: period.status,
    details: details.join(" · "),
  };
  return {
    ...existing,
    startDate: period.startDate,
    endDate: period.endDate,
    startTime: period.startTime,
    endTime: period.endTime,
    ...(period.motif ? { motif: period.motif } : { motif: undefined }),
    status: period.status,
    ...(period.status === "valide" ? { validatedAt: existing.validatedAt ?? now } : {}),
    updatedById: actor.id,
    updatedByName: actor.fullName,
    updatedByRole: actor.role,
    updatedAt: now,
    history: [trace, ...(Array.isArray(existing.history) ? existing.history : [])],
  };
}
