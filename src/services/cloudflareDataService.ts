/**
 * Same-origin Cloudflare business-data transport.
 *
 * Bootstrap, generic record mutations and typed employee/management workflow
 * actions are available. This transport is intentionally not wired into App.tsx
 * yet: the React app stays on its local data path until every collection policy,
 * remaining workflow and multi-device validation is complete.
 */

import type { CloudflareAuthUser } from "./cloudflareAuthService";

export interface CloudflareBootstrapResponse {
  schemaVersion: 1;
  actor: CloudflareAuthUser;
  permissions: string[];
  canAccessPlanning: boolean;
  users: CloudflareAuthUser[];
  data: Record<string, unknown[]>;
  counts: Record<string, number>;
  versions?: Record<string, Record<string, string>>;
}

export interface CloudflareDataMutationOperation {
  operation: "create" | "update" | "delete";
  collection: string;
  recordId: string;
  payload?: Record<string, unknown>;
  expectedUpdatedAt?: string;
}

export interface CloudflareDataMutationResult {
  operation: "create" | "update" | "delete";
  collection: string;
  recordId: string;
  updatedAt: string | null;
}

export interface CloudflarePlanningAccessUser {
  id: string;
  fullName: string;
  role: "admin" | "manager" | "supervisor" | "employee";
  enabled: boolean;
}

export interface CloudflareManagedUser extends CloudflareAuthUser {
  accountStatus: "actif" | "desactive" | "archive";
  updatedAt?: string;
}

export interface CloudflareCreateUserInput {
  username?: string;
  matricule?: string;
  fullName: string;
  email?: string;
  password: string;
  role: "admin" | "manager" | "supervisor" | "employee";
  profile?: Record<string, unknown>;
  assignedProjectIds?: string[];
}

export interface CloudflareUpdateUserInput {
  userId: string;
  username?: string;
  matricule?: string;
  email?: string;
  fullName?: string;
  role?: "admin" | "manager" | "supervisor" | "employee";
  accountStatus?: "actif" | "desactive" | "archive";
  password?: string;
  profile?: Record<string, unknown>;
  assignedProjectIds?: string[];
}

export interface CloudflareExcelImportRow {
  rowNumber?: number;
  fullName: string;
  matricule: string;
  role?: "employee" | "supervisor" | "manager" | "admin";
  rawRole?: string;
  rawProjects?: string;
  projectIds?: string[];
}

export interface CloudflareExcelImportAccount {
  id: string;
  fullName: string;
  matricule: string;
  role: "employee" | "supervisor" | "manager";
  roleLabel: string;
  assignedProjects: string[];
  provisionalPassword: string;
}

export interface CloudflareExcelImportResponse {
  createdAccounts: CloudflareExcelImportAccount[];
  rejectedItems: Array<{ rowNumber: number; fullName: string; matricule: string; reason: string }>;
  createdCount: number;
  rejectedCount: number;
}

type ApiErrorBody = { error?: unknown; message?: unknown };

export class CloudflareDataError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "CloudflareDataError";
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(path: string): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const body = payload && typeof payload === "object"
      ? payload as ApiErrorBody
      : {};
    const code = typeof body.error === "string" ? body.error : "request_failed";
    const message = code === "authentication_required"
      ? "Session expirée. Veuillez vous reconnecter."
      : code === "migration_in_progress"
        ? "Une migration est en cours. Les modifications sont temporairement bloquées."
        : code === "data_record_version_conflict" || code === "data_mutation_conflict"
          ? "Cette donnée a été modifiée ailleurs. Rechargez-la avant de réessayer."
          : code === "forbidden" || code === "forbidden_admin_config_mutation"
            ? "Vous n’avez pas les droits nécessaires pour cette modification."
            : code === "bootstrap_too_large" || code === "bootstrap_response_too_large"
              ? "Les données sont trop volumineuses pour être chargées en une seule fois."
              : code === "active_timer_already_exists"
                ? "Une minuterie est déjà en cours."
                : code === "active_timer_not_found"
                  ? "Aucune minuterie active à modifier ou terminer."
                  : code === "pause_slot_already_used"
                    ? "Ce créneau de pause a déjà été utilisé aujourd'hui."
                    : code === "leave_period_conflict"
                      ? "Cette période chevauche un congé déjà validé."
                      : typeof body.message === "string" ? body.message : code;
    throw new CloudflareDataError(message, response.status, code);
  }

  return payload as T;
}

function isBootstrapResponse(value: unknown): value is CloudflareBootstrapResponse {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  if (result.schemaVersion !== 1 || !Array.isArray(result.permissions) ||
      !result.permissions.every((permission) => typeof permission === "string") ||
      typeof result.canAccessPlanning !== "boolean" ||
      !result.actor || typeof result.actor !== "object" || Array.isArray(result.actor) ||
      !Array.isArray(result.users) ||
      !result.users.every((user) => Boolean(user) && typeof user === "object" &&
        !Array.isArray(user) && typeof (user as Record<string, unknown>).id === "string") ||
      !result.data || typeof result.data !== "object" || Array.isArray(result.data) ||
      !result.counts || typeof result.counts !== "object" || Array.isArray(result.counts)) return false;
  if (typeof (result.actor as Record<string, unknown>).id !== "string" ||
      typeof (result.actor as Record<string, unknown>).fullName !== "string" ||
      !["admin", "manager", "supervisor", "employee"].includes(String((result.actor as Record<string, unknown>).role))) return false;
  const data = result.data as Record<string, unknown>;
  const counts = result.counts as Record<string, unknown>;
  if (!Object.values(data).every(Array.isArray) ||
      !Object.values(counts).every(
        (count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
      )) return false;
  const dataKeys = Object.keys(data).sort();
  const countKeys = Object.keys(counts).sort();
  if (dataKeys.length !== countKeys.length ||
      !dataKeys.every((key, index) => key === countKeys[index] &&
        (counts[key] as number) === (data[key] as unknown[]).length)) return false;

  if (result.versions !== undefined) {
    if (!result.versions || typeof result.versions !== "object" || Array.isArray(result.versions)) return false;
    const versions = result.versions as Record<string, unknown>;
    const versionKeys = Object.keys(versions).sort();
    if (versionKeys.length !== dataKeys.length ||
        !dataKeys.every((key, index) => key === versionKeys[index])) return false;
    for (const collection of dataKeys) {
      const collectionVersions = versions[collection];
      if (!collectionVersions || typeof collectionVersions !== "object" || Array.isArray(collectionVersions)) return false;
      const rows = data[collection] as unknown[];
      const ids = new Set(rows.flatMap((row) =>
        row && typeof row === "object" && typeof (row as Record<string, unknown>).id === "string"
          ? [(row as Record<string, unknown>).id as string]
          : []
      ));
      const entries = Object.entries(collectionVersions as Record<string, unknown>);
      if (entries.some(([recordId, updatedAt]) =>
        !ids.has(recordId) || typeof updatedAt !== "string" || !updatedAt
      )) return false;
    }
  }
  return true;
}

 
async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const body = payload && typeof payload === "object"
      ? payload as ApiErrorBody
      : {};
    const code = typeof body.error === "string" ? body.error : "request_failed";
    const message = code === "authentication_required"
      ? "Session expirée. Veuillez vous reconnecter."
      : code === "migration_in_progress"
        ? "Une migration est en cours. Les modifications sont temporairement bloquées."
        : code === "data_record_version_conflict" || code === "data_mutation_conflict"
          ? "Cette donnée a été modifiée ailleurs. Rechargez-la avant de réessayer."
          : code === "forbidden" || code === "forbidden_admin_config_mutation"
            ? "Vous n’avez pas les droits nécessaires pour cette modification."
            : code === "active_timer_already_exists"
              ? "Une minuterie est déjà en cours."
              : code === "active_timer_not_found"
                ? "Aucune minuterie active à modifier ou terminer."
                : code === "pause_slot_already_used"
                  ? "Ce créneau de pause a déjà été utilisé aujourd'hui."
                  : code === "leave_period_conflict"
                    ? "Cette période chevauche un congé déjà validé."
                    : typeof body.message === "string" ? body.message : code;
    throw new CloudflareDataError(message, response.status, code);
  }

  return payload as T;
}

export type CloudflareActionResponse = Record<string, unknown>;

async function postAction(
  path: string,
  operationId: string,
  payload: Record<string, unknown> = {},
): Promise<CloudflareActionResponse> {
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(operationId)) {
    throw new CloudflareDataError("L’identifiant de reprise est invalide.", 400, "invalid_operation_id");
  }
  const result = await postJson<unknown>(path, { ...payload, operationId });
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new CloudflareDataError("La réponse de l'opération est invalide.", 502, "invalid_action_response");
  }
  return result as CloudflareActionResponse;
}

function isManagedUser(value: unknown): value is CloudflareManagedUser {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const user = value as Record<string, unknown>;
  return typeof user.id === "string" && user.id.trim().length > 0 &&
    typeof user.fullName === "string" && user.fullName.trim().length > 0 &&
    ["admin", "manager", "supervisor", "employee"].includes(String(user.role)) &&
    typeof user.isPrimaryAdmin === "boolean" &&
    ["actif", "desactive", "archive"].includes(String(user.accountStatus));
}

function isExcelImportResponse(value: unknown): value is CloudflareExcelImportResponse {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  if (!Array.isArray(result.createdAccounts) || !Array.isArray(result.rejectedItems) ||
      typeof result.createdCount !== "number" || typeof result.rejectedCount !== "number" ||
      result.createdCount !== result.createdAccounts.length || result.rejectedCount !== result.rejectedItems.length) return false;
  const validAccounts = result.createdAccounts.every((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const account = item as Record<string, unknown>;
    return typeof account.id === "string" && typeof account.fullName === "string" &&
      typeof account.matricule === "string" && ["employee", "supervisor", "manager"].includes(String(account.role)) &&
      typeof account.roleLabel === "string" && Array.isArray(account.assignedProjects) &&
      account.assignedProjects.every((project) => typeof project === "string") &&
      typeof account.provisionalPassword === "string";
  });
  const validRejections = result.rejectedItems.every((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const rejected = item as Record<string, unknown>;
    return typeof rejected.rowNumber === "number" && typeof rejected.fullName === "string" &&
      typeof rejected.matricule === "string" && typeof rejected.reason === "string";
  });
  return validAccounts && validRejections;
}

function isMutationResults(value: unknown, expectedCount: number): value is { results: CloudflareDataMutationResult[] } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const results = (value as Record<string, unknown>).results;
  if (!Array.isArray(results) || results.length !== expectedCount) return false;
  return results.every((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const result = item as Record<string, unknown>;
    return ["create", "update", "delete"].includes(String(result.operation)) &&
      typeof result.collection === "string" && typeof result.recordId === "string" &&
      (result.updatedAt === null || typeof result.updatedAt === "string");
  });
}

export const cloudflareDataService = {
  async getBootstrap(): Promise<CloudflareBootstrapResponse> {
    const result = await requestJson<unknown>("/data/bootstrap");
    if (!isBootstrapResponse(result)) {
      throw new CloudflareDataError("La réponse de synchronisation est invalide.", 502, "invalid_bootstrap_response");
    }
    return result;
  },

  async getUsers(): Promise<CloudflareManagedUser[]> {
    const result = await requestJson<unknown>("/users");
    if (!result || typeof result !== "object" || Array.isArray(result) ||
        !Array.isArray((result as Record<string, unknown>).users) ||
        !((result as Record<string, unknown>).users as unknown[]).every(isManagedUser)) {
      throw new CloudflareDataError("La réponse des comptes est invalide.", 502, "invalid_users_response");
    }
    return (result as { users: CloudflareManagedUser[] }).users;
  },

  async createUser(operationId: string, input: CloudflareCreateUserInput): Promise<CloudflareManagedUser> {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(operationId)) {
      throw new CloudflareDataError("L’identifiant de reprise est invalide.", 400, "invalid_operation_id");
    }
    const result = await postJson<unknown>("/users", { ...input, operationId });
    if (!result || typeof result !== "object" || Array.isArray(result) ||
        !isManagedUser((result as Record<string, unknown>).user)) {
      throw new CloudflareDataError("La réponse de création du compte est invalide.", 502, "invalid_user_response");
    }
    return (result as { user: CloudflareManagedUser }).user;
  },

  async updateUser(operationId: string, input: CloudflareUpdateUserInput): Promise<CloudflareManagedUser> {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(operationId)) {
      throw new CloudflareDataError("L’identifiant de reprise est invalide.", 400, "invalid_operation_id");
    }
    if (!input.userId.trim()) {
      throw new CloudflareDataError("Le compte cible est invalide.", 400, "invalid_user_id");
    }
    const result = await postJson<unknown>("/users/update", { ...input, operationId });
    if (!result || typeof result !== "object" || Array.isArray(result) ||
        !isManagedUser((result as Record<string, unknown>).user)) {
      throw new CloudflareDataError("La réponse de mise à jour du compte est invalide.", 502, "invalid_user_response");
    }
    return (result as { user: CloudflareManagedUser }).user;
  },

  async getPlanningAccess(): Promise<CloudflarePlanningAccessUser[]> {
    const result = await requestJson<unknown>("/access/planning");
    if (!result || typeof result !== "object" || Array.isArray(result) ||
        !Array.isArray((result as Record<string, unknown>).users)) {
      throw new CloudflareDataError("La réponse des accès Planning est invalide.", 502, "invalid_planning_access_response");
    }
    const users = (result as { users: unknown[] }).users;
    if (!users.every((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      const user = item as Record<string, unknown>;
      return typeof user.id === "string" && user.id.trim().length > 0 &&
        typeof user.fullName === "string" && user.fullName.trim().length > 0 &&
        ["admin", "manager", "supervisor", "employee"].includes(String(user.role)) &&
        typeof user.enabled === "boolean";
    })) {
      throw new CloudflareDataError("La réponse des accès Planning est invalide.", 502, "invalid_planning_access_response");
    }
    const ids = users.map((item) => (item as { id: string }).id);
    if (new Set(ids).size !== ids.length) {
      throw new CloudflareDataError("La réponse des accès Planning contient des doublons.", 502, "invalid_planning_access_response");
    }
    return users as CloudflarePlanningAccessUser[];
  },

  async getSupervisorPermissions(): Promise<{ allowedOptions: string[]; enabled: string[] }> {
    const result = await requestJson<unknown>("/access/supervisor-permissions");
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new CloudflareDataError("La réponse des permissions superviseur est invalide.", 502, "invalid_supervisor_permissions_response");
    }
    const value = result as Record<string, unknown>;
    if (!Array.isArray(value.allowedOptions) || !value.allowedOptions.every((item) => typeof item === "string") ||
        !Array.isArray(value.enabled) || !value.enabled.every((item) => typeof item === "string") ||
        value.enabled.some((item) => !(value.allowedOptions as string[]).includes(item))) {
      throw new CloudflareDataError("La réponse des permissions superviseur est invalide.", 502, "invalid_supervisor_permissions_response");
    }
    return { allowedOptions: value.allowedOptions as string[], enabled: value.enabled as string[] };
  },

  async saveSupervisorPermissions(
    operationId: string,
    permissions: readonly string[],
  ): Promise<{ ok: true; enabled: string[]; replayed?: boolean }> {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(operationId)) {
      throw new CloudflareDataError("L’identifiant de reprise est invalide.", 400, "invalid_operation_id");
    }
    if (new Set(permissions).size !== permissions.length ||
        permissions.some((permission) => typeof permission !== "string" || !permission.trim())) {
      throw new CloudflareDataError("La liste des permissions est invalide.", 400, "invalid_permissions");
    }
    const result = await postJson<unknown>("/access/supervisor-permissions", {
      operationId,
      permissions: [...permissions],
    });
    if (!result || typeof result !== "object" || Array.isArray(result) ||
        (result as Record<string, unknown>).ok !== true ||
        !Array.isArray((result as Record<string, unknown>).enabled) ||
        !((result as Record<string, unknown>).enabled as unknown[]).every((item) => typeof item === "string")) {
      throw new CloudflareDataError("La réponse de mise à jour des permissions est invalide.", 502, "invalid_supervisor_permissions_response");
    }
    return result as { ok: true; enabled: string[]; replayed?: boolean };
  },

  async importUsers(
    operationId: string,
    rows: readonly CloudflareExcelImportRow[],
  ): Promise<CloudflareExcelImportResponse> {
    if (!/^[A-Za-z0-9._:-]{16,100}$/.test(operationId)) {
      throw new CloudflareDataError("L’identifiant de reprise est invalide.", 400, "invalid_operation_id");
    }
    if (!rows.length) {
      throw new CloudflareDataError("Aucune ligne à importer.", 400, "invalid_import_rows");
    }

    const combined: CloudflareExcelImportResponse = {
      createdAccounts: [],
      rejectedItems: [],
      createdCount: 0,
      rejectedCount: 0,
    };
    for (let offset = 0, chunkIndex = 0; offset < rows.length; offset += 10, chunkIndex += 1) {
      const chunk = rows.slice(offset, offset + 10);
      const chunkOperationId = `${operationId}:excel:${chunkIndex}`;
      const result = await postJson<unknown>("/users/import", {
        operationId: chunkOperationId,
        rows: chunk,
      });
      if (!isExcelImportResponse(result)) {
        throw new CloudflareDataError("La réponse d’import Excel est invalide.", 502, "invalid_excel_import_response");
      }
      combined.createdAccounts.push(...result.createdAccounts);
      combined.rejectedItems.push(...result.rejectedItems);
      combined.createdCount += result.createdCount;
      combined.rejectedCount += result.rejectedCount;
    }
    return combined;
  },

  async mutate(operationId: string, operations: readonly CloudflareDataMutationOperation[]): Promise<CloudflareDataMutationResult[]> {
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(operationId)) {
      throw new CloudflareDataError("L’identifiant de reprise est invalide.", 400, "invalid_operation_id");
    }
    if (!operations.length || operations.length > 25) {
      throw new CloudflareDataError("Le lot de modifications est invalide.", 400, "invalid_mutation_batch");
    }
    const result = await postJson<unknown>("/data/mutations", { operationId, operations });
    if (!isMutationResults(result, operations.length)) {
      throw new CloudflareDataError("La réponse de modification est invalide.", 502, "invalid_mutation_response");
    }
    return result.results;
  },

  async transitionShift(operationId: string, status: "present" | "absent") {
    return postAction("/shift/transition", operationId, { status });
  },

  async startTreatment(operationId: string, projectId: string) {
    return postAction("/shift/start-treatment", operationId, { projectId });
  },

  async startPause(operationId: string, slot: "pause_matin" | "pause_apres_midi" | "pause_dejeuner") {
    return postAction("/shift/start-pause", operationId, { slot });
  },

  async startOuting(
    operationId: string,
    reason: string,
    authorizationRequestId?: string,
  ) {
    return postAction("/shift/start-outing", operationId, {
      reason,
      ...(authorizationRequestId ? { authorizationRequestId } : {}),
    });
  },

  async updateActiveTimer(operationId: string, patch: Record<string, unknown>) {
    return postAction("/shift/update-active", operationId, { patch });
  },

  async completeActiveTimer(operationId: string) {
    return postAction("/shift/complete", operationId);
  },

  async saveEmployeeSchedule(
    operationId: string,
    input: {
      userId: string;
      plannedStart: string;
      plannedEnd: string;
      restDays: string[];
      isCustom: boolean;
      exceptionNote?: string;
    },
  ) {
    return postAction("/schedules/save", operationId, input);
  },

  async savePlanningManualRow(
    operationId: string,
    input: {
      weekStartYmd: string;
      dateYmd: string;
      slotIndex: number;
      matricule: string;
      employeeName: string;
      startTime: string;
      endTime: string;
      motif: string;
      remplacant: string;
    },
  ) {
    return postAction("/planning/manual-row", operationId, input);
  },

  async addPlanningDayRow(operationId: string, dateYmd: string) {
    return postAction("/planning/day-row/add", operationId, { dateYmd });
  },

  async deletePlanningManualRow(operationId: string, dateYmd: string, slotIndex: number) {
    return postAction("/planning/manual-row/delete", operationId, { dateYmd, slotIndex });
  },

  async setPlanningAccess(operationId: string, userId: string, authorized: boolean) {
    return postAction("/planning/access", operationId, { userId, authorized });
  },

  async createOutingRequest(
    operationId: string,
    input: { reason: "sortie_medecin" | "sortie_personnelle"; details?: string; plannedWindow?: string },
  ) {
    return postAction("/outing-requests", operationId, input);
  },

  async reviewOutingRequest(
    operationId: string,
    requestId: string,
    decision: "approuvee" | "refusee",
  ) {
    return postAction("/outing-requests/review", operationId, { requestId, decision });
  },

  async createLeave(
    operationId: string,
    input: {
      employeeId: string; startDate: string; endDate: string; startTime: string;
      endTime: string; motif?: string; status?: "en_attente" | "valide" | "refuse";
    },
  ) {
    return postAction("/leaves", operationId, input);
  },

  async updateLeave(
    operationId: string,
    leaveId: string,
    patch: Partial<{
      startDate: string; endDate: string; startTime: string; endTime: string;
      motif: string; status: "en_attente" | "valide" | "refuse";
    }>,
  ) {
    return postAction("/leaves/update", operationId, { leaveId, ...patch });
  },

  async reviewQualityControl(
    operationId: string,
    input: {
      qualityRecordId: string;
      status: "valide" | "valide_observation" | "a_corriger" | "rejete";
      criteriaResults: Array<{ criterionId: string; rating: "conforme" | "non_conforme" | "non_applicable" }>;
      observations?: string;
    },
  ) {
    return postAction("/quality-controls/review", operationId, input);
  },

  async createCorrectionRequest(operationId: string, activityId: string, reason: string) {
    return postAction("/correction-requests", operationId, { activityId, reason });
  },

  async reviewCorrectionRequest(
    operationId: string,
    requestId: string,
    decision: "approuvee" | "refusee",
    note?: string,
  ) {
    return postAction("/correction-requests/review", operationId, { requestId, decision, note: note ?? "" });
  },
};
