import {
  INITIAL_ADMIN_CONFIG,
  INITIAL_COMPANIES,
  INITIAL_COMPANY_TASK_MAP,
  INITIAL_FORM_TEMPLATES,
  INITIAL_QUALITY_CRITERIA,
  INITIAL_REFERENCE_TIMES,
  INITIAL_TASKS,
} from "../data/mockData";

/**
 * Read-only normalization of the legacy localStorage layout.
 *
 * This module never writes to storage. Missing keys with historical seeded
 * defaults are represented from the same constants as storageService; other
 * absent collections use their legacy empty default. Malformed present keys
 * remain undefined so comparisons report "incomplete".
 */
export interface LocalStorageReader {
  readonly length: number;
  getItem(key: string): string | null;
  key(index: number): string | null;
}

export type LocalDataSnapshot = Record<string, unknown[] | undefined>;

const KEYS = {
  shiftPrefix: "owtrackers_shift_v2_",
  activitiesPrefix: "owtrackers_activities_v3_",
  adminConfig: "owtrackers_admin_config_v1",
  schedules: "owtrackers_schedules_v2",
  outingRequests: "owtrackers_outing_requests_v2",
  companies: "owtrackers_companies_v1",
  tasks: "owtrackers_tasks_v1",
  companyTaskMap: "owtrackers_company_task_map_v1",
  teams: "owtrackers_teams_v2",
  referenceTimes: "owtrackers_ref_times_v1",
  objectives: "owtrackers_objectives_v2",
  qualityCriteria: "owtrackers_qc_criteria_v1",
  qualityRecords: "owtrackers_qc_records_v2",
  correctionRequests: "owtrackers_correction_requests_v2",
  auditLogs: "owtrackers_audit_logs_v2",
  projects: "owtrackers_projects_v1",
  formTemplates: "owtrackers_form_templates_v1",
  leaves: "owtrackers_leaves_v1",
  planningManualRows: "owtrackers_planning_manual_rows_v1",
  planningDayCounts: "owtrackers_planning_day_counts_v1",
} as const;

function readJson(storage: LocalStorageReader, key: string): unknown | undefined {
  const raw = storage.getItem(key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function readArray(storage: LocalStorageReader, key: string): unknown[] | undefined {
  const raw = storage.getItem(key);
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function readAdminConfig(storage: LocalStorageReader): unknown[] | undefined {
  const raw = storage.getItem(KEYS.adminConfig);
  if (raw === null) return [{ ...INITIAL_ADMIN_CONFIG, id: "__global__" }];
  const value = readJson(storage, KEYS.adminConfig);
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const config = value as Record<string, unknown>;
  // Match storageService.getAdminConfig(): the legacy validity sentinel is
  // lunchBreakMinutes. A malformed stored object must not look like empty data.
  if (typeof config.lunchBreakMinutes !== "number") return undefined;
  return [{ ...config, id: "__global__" }];
}

function readSchedules(storage: LocalStorageReader): unknown[] | undefined {
  const rows = readArray(storage, KEYS.schedules);
  if (!rows) return undefined;
  const normalized = rows.map((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    if (typeof row.userId !== "string" || !row.userId ||
        (row.id !== undefined && row.id !== row.userId)) return null;
    return { ...row, id: row.userId };
  });
  return normalized.every((row) => row !== null) ? normalized : undefined;
}

function readCompanyTaskMap(storage: LocalStorageReader): unknown[] | undefined {
  const raw = storage.getItem(KEYS.companyTaskMap);
  if (raw === null) return Object.entries(INITIAL_COMPANY_TASK_MAP).map(([companyId, taskIds]) => ({ id: companyId, taskIds: [...taskIds] }));
  const value = readJson(storage, KEYS.companyTaskMap);
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.every(([companyId, taskIds]) =>
    Boolean(companyId) && Array.isArray(taskIds) &&
    taskIds.every((taskId) => typeof taskId === "string" && taskId.length > 0)
  )) return undefined;
  return entries.map(([companyId, taskIds]) => ({ id: companyId, taskIds }));
}

function readPlanningDayCounts(storage: LocalStorageReader): unknown[] | undefined {
  const raw = storage.getItem(KEYS.planningDayCounts);
  if (raw === null) return [];
  const value = readJson(storage, KEYS.planningDayCounts);
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.every(([dateYmd, count]) =>
    /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateYmd) &&
    Number.isSafeInteger(count) && Number(count) >= 0
  )) return undefined;
  return entries.map(([dateYmd, count]) => ({ id: dateYmd, count }));
}

function readDynamicRows(
  storage: LocalStorageReader,
  prefix: string,
  normalize: (value: unknown, ownerId: string) => unknown | null,
): unknown[] | undefined {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  if (keys.length === 0) return [];

  const rows: unknown[] = [];
  for (const key of keys.sort()) {
    const ownerId = key.slice(prefix.length);
    if (!ownerId) return undefined;
    const value = readJson(storage, key);
    if (value === undefined) return undefined;
    const normalized = normalize(value, ownerId);
    if (normalized === null) return undefined;
    if (Array.isArray(normalized)) rows.push(...normalized);
    else rows.push(normalized);
  }
  return rows;
}

function remapSnapshotUserReferences(
  snapshot: LocalDataSnapshot,
  userIds: Readonly<Record<string, string>>,
): LocalDataSnapshot {
  const required = (value: unknown): string | null =>
    typeof value === "string" && userIds[value] ? userIds[value] : null;
  const mapRows = (
    collection: string,
    transform: (row: Record<string, unknown>) => Record<string, unknown> | null,
  ) => {
    const rows = snapshot[collection];
    if (!rows) return;
    const mapped = rows.map((value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? transform(value as Record<string, unknown>)
        : null
    );
    snapshot[collection] = mapped.every((row) => row !== null) ? mapped : undefined;
  };

  mapRows("schedules", (row) => {
    const userId = required(row.userId);
    return userId ? { ...row, userId, id: userId } : null;
  });
  for (const collection of ["outing_requests", "activities"] as const) {
    mapRows(collection, (row) => {
      const userId = required(row.userId);
      return userId ? { ...row, userId } : null;
    });
  }
  mapRows("shift_states", (row) => {
    const userId = required(row.userId);
    return userId ? { ...row, userId, id: userId } : null;
  });
  for (const collection of ["quality_records", "correction_requests"] as const) {
    mapRows(collection, (row) => {
      const employeeId = required(row.employeeId);
      return employeeId ? { ...row, employeeId } : null;
    });
  }
  mapRows("leaves", (row) => {
    const employeeId = required(row.employeeId);
    const createdById = required(row.createdById);
    if (!employeeId || !createdById) return null;
    const updatedById = row.updatedById === undefined || row.updatedById === null || row.updatedById === ""
      ? row.updatedById
      : required(row.updatedById);
    if (row.updatedById !== undefined && row.updatedById !== null && row.updatedById !== "" && updatedById === null) return null;
    let history = row.history;
    if (Array.isArray(history)) {
      const mappedHistory = history.map((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
        const actorId = required((entry as Record<string, unknown>).actorId);
        return actorId ? { ...(entry as Record<string, unknown>), actorId } : null;
      });
      if (mappedHistory.some((entry) => entry === null)) return null;
      history = mappedHistory;
    }
    return { ...row, employeeId, createdById, ...(row.updatedById !== undefined ? { updatedById } : {}), ...(history !== undefined ? { history } : {}) };
  });
  mapRows("objectives", (row) => {
    if (row.scopeType !== "employee") return row;
    const scopeId = required(row.scopeId);
    return scopeId ? { ...row, scopeId } : null;
  });
  mapRows("teams", (row) => {
    const supervisorId = row.supervisorId === undefined || row.supervisorId === null || row.supervisorId === ""
      ? row.supervisorId
      : required(row.supervisorId);
    if (row.supervisorId !== undefined && row.supervisorId !== null && row.supervisorId !== "" && supervisorId === null) return null;
    return { ...row, ...(row.supervisorId !== undefined ? { supervisorId } : {}) };
  });
  mapRows("projects", (row) => {
    const mapped: Record<string, unknown> = { ...row };
    for (const field of ["addedEmployeeIds", "excludedEmployeeIds"] as const) {
      if (row[field] === undefined) continue;
      if (!Array.isArray(row[field])) return null;
      const ids = row[field].map(required);
      if (ids.some((value) => value === null)) return null;
      mapped[field] = ids;
    }
    if (Array.isArray(row.formVersions)) {
      const versions = row.formVersions.map((value) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        const version = value as Record<string, unknown>;
        if (!("publishedById" in version)) return version;
        const publishedById = required(version.publishedById);
        return publishedById ? { ...version, publishedById } : null;
      });
      if (versions.some((value) => value === null)) return null;
      mapped.formVersions = versions;
    }
    return mapped;
  });
  return snapshot;
}

/**
 * Produces the local side of a comparison without triggering storage getters.
 * Pass the browser's localStorage explicitly; tests can provide an in-memory
 * implementation. This reads the whole local dataset, so it is suitable only
 * when compared with an admin bootstrap using the same account state.
 */
export function readLocalDataSnapshot(
  storage: LocalStorageReader,
  sourceToTargetUserIds?: Readonly<Record<string, string>>,
): LocalDataSnapshot {
  const snapshot: LocalDataSnapshot = {
    admin_config: readAdminConfig(storage),
    schedules: readSchedules(storage),
    outing_requests: readArray(storage, KEYS.outingRequests),
    companies: storage.getItem(KEYS.companies) === null ? [...INITIAL_COMPANIES] : readArray(storage, KEYS.companies),
    tasks: storage.getItem(KEYS.tasks) === null ? [...INITIAL_TASKS] : readArray(storage, KEYS.tasks),
    company_task_map: readCompanyTaskMap(storage),
    teams: readArray(storage, KEYS.teams),
    reference_times: storage.getItem(KEYS.referenceTimes) === null ? [...INITIAL_REFERENCE_TIMES] : readArray(storage, KEYS.referenceTimes),
    objectives: readArray(storage, KEYS.objectives),
    quality_criteria: storage.getItem(KEYS.qualityCriteria) === null ? [...INITIAL_QUALITY_CRITERIA] : readArray(storage, KEYS.qualityCriteria),
    quality_records: readArray(storage, KEYS.qualityRecords),
    correction_requests: readArray(storage, KEYS.correctionRequests),
    legacy_audit_logs: readArray(storage, KEYS.auditLogs),
    projects: readArray(storage, KEYS.projects),
    form_templates: storage.getItem(KEYS.formTemplates) === null ? [...INITIAL_FORM_TEMPLATES] : readArray(storage, KEYS.formTemplates),
    leaves: readArray(storage, KEYS.leaves),
    planning_manual_rows: readArray(storage, KEYS.planningManualRows),
    planning_day_counts: readPlanningDayCounts(storage),
    shift_states: readDynamicRows(storage, KEYS.shiftPrefix, (value, ownerId) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const row = value as Record<string, unknown>;
      if (row.userId !== ownerId) return null;
      return { ...row, id: ownerId };
    }),
    activities: readDynamicRows(storage, KEYS.activitiesPrefix, (value, ownerId) => {
      if (!Array.isArray(value)) return null;
      return value.every((row) => row && typeof row === "object" &&
        !Array.isArray(row) &&
        typeof (row as Record<string, unknown>).id === "string" &&
        (row as Record<string, unknown>).userId === ownerId)
        ? value
        : null;
    }),
  };

  return sourceToTargetUserIds
    ? remapSnapshotUserReferences(snapshot, sourceToTargetUserIds)
    : snapshot;
}

/** Create the local side of the common read-only repository contract. */
export function createLocalReadOnlyRepository(
  storage: LocalStorageReader,
  enabled = true,
  sourceToTargetUserIds?: Readonly<Record<string, string>>,
): import("./readRepository").ReadRepository<LocalDataSnapshot> {
  return Object.freeze({
    source: "local" as const,
    isEnabled: () => enabled,
    async loadSnapshot(): Promise<LocalDataSnapshot> {
      if (!enabled) throw new Error("Lecture locale désactivée.");
      return readLocalDataSnapshot(storage, sourceToTargetUserIds);
    },
  });
}
