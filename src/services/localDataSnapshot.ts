/**
 * Read-only normalization of the legacy localStorage layout.
 *
 * This module never writes to storage and does not initialize missing defaults.
 * Missing or malformed keys remain undefined so comparisons report "incomplete"
 * instead of treating unreadable data as an empty collection.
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
  const value = readJson(storage, key);
  return Array.isArray(value) ? value : undefined;
}

function readCompanyTaskMap(storage: LocalStorageReader): unknown[] | undefined {
  const value = readJson(storage, KEYS.companyTaskMap);
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.entries(value as Record<string, unknown>)
    .map(([companyId, taskIds]) => ({ id: companyId, companyId, taskIds }));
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
  if (keys.length === 0) return undefined;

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

/**
 * Produces the local side of a comparison without triggering storage getters.
 * Pass the browser's localStorage explicitly; tests can provide an in-memory
 * implementation. This reads the whole local dataset, so it is suitable only
 * when compared with an admin/manager bootstrap using the same account state.
 */
export function readLocalDataSnapshot(storage: LocalStorageReader): LocalDataSnapshot {
  const snapshot: LocalDataSnapshot = {
    admin_config: undefined,
    schedules: readArray(storage, KEYS.schedules),
    outing_requests: readArray(storage, KEYS.outingRequests),
    companies: readArray(storage, KEYS.companies),
    tasks: readArray(storage, KEYS.tasks),
    company_task_map: readCompanyTaskMap(storage),
    teams: readArray(storage, KEYS.teams),
    reference_times: readArray(storage, KEYS.referenceTimes),
    objectives: readArray(storage, KEYS.objectives),
    quality_criteria: readArray(storage, KEYS.qualityCriteria),
    quality_records: readArray(storage, KEYS.qualityRecords),
    correction_requests: readArray(storage, KEYS.correctionRequests),
    legacy_audit_logs: readArray(storage, KEYS.auditLogs),
    projects: readArray(storage, KEYS.projects),
    form_templates: readArray(storage, KEYS.formTemplates),
    leaves: readArray(storage, KEYS.leaves),
    planning_manual_rows: readArray(storage, KEYS.planningManualRows),
    // Day-count data is a date->count map locally but row records remotely.
    // Keep it incomplete until the canonical remote row shape is confirmed.
    planning_day_counts: undefined,
    shift_states: readDynamicRows(storage, KEYS.shiftPrefix, (value, ownerId) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const row = value as Record<string, unknown>;
      if (row.userId !== ownerId) return null;
      return { ...row, id: ownerId };
    }),
    activities: readDynamicRows(storage, KEYS.activitiesPrefix, (value, ownerId) => {
      if (!Array.isArray(value)) return null;
      return value.every((row) => row && typeof row === "object" &&
        !Array.isArray(row) && typeof (row as Record<string, unknown>).id === "string")
        ? value
        : null;
    }),
  };

  // The local singleton and day-count layouts need a confirmed canonical
  // record ID before they can be compared safely against D1.
  return snapshot;
}

/** Create the local side of the common read-only repository contract. */
export function createLocalReadOnlyRepository(
  storage: LocalStorageReader,
  enabled = true,
): import("./readRepository").ReadRepository<LocalDataSnapshot> {
  return Object.freeze({
    source: "local" as const,
    isEnabled: () => enabled,
    async loadSnapshot(): Promise<LocalDataSnapshot> {
      if (!enabled) throw new Error("Lecture locale désactivée.");
      return readLocalDataSnapshot(storage);
    },
  });
}
