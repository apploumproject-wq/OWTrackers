import { remapMigrationUserIds } from "./migration-remap";
export type MigrationImportTarget = "users" | "app_records" | "supervisor_permissions" | "planning_access";

export interface MigrationImportRecord {
  recordId: string;
  ownerUserId: string | null;
  payload: Record<string, unknown>;
}

export interface MigrationImportChunk {
  chunkKey: string;
  target: MigrationImportTarget;
  collection: string;
  chunkIndex: number;
  records: MigrationImportRecord[];
}

export interface MigrationImportPlan {
  valid: boolean;
  totalRecordCount: number;
  chunks: MigrationImportChunk[];
  countsByCollection: Record<string, number>;
  issues: Array<{ code: string; path: string }>;
}

type Obj = Record<string, unknown>;
const USER_KEY = "owtrackers_accounts_v2";
const SUPERVISOR_PERMISSIONS = [
  "manage:employees", "manage:schedules", "manage:quality",
  "view:objectives_stats", "approve:outings", "export:reports",
] as const;
// The legacy getter persists the full role baseline, including fixed rights.
// Only configurable rights are copied into the dedicated D1 table.
const LEGACY_FIXED_SUPERVISOR_PERMISSIONS = [
  "view:own_profile", "view:management_dashboard", "manage:leaves", "view:projects",
] as const;
const VALID_STORED_SUPERVISOR_PERMISSIONS = new Set<string>([
  ...SUPERVISOR_PERMISSIONS,
  ...LEGACY_FIXED_SUPERVISOR_PERMISSIONS,
]);

const ARRAY_COLLECTIONS: ReadonlyArray<readonly [string, string]> = [
  ["owtrackers_schedules_v2", "schedules"],
  ["owtrackers_outing_requests_v2", "outing_requests"],
  ["owtrackers_companies_v1", "companies"],
  ["owtrackers_tasks_v1", "tasks"],
  ["owtrackers_teams_v2", "teams"],
  ["owtrackers_ref_times_v1", "reference_times"],
  ["owtrackers_objectives_v2", "objectives"],
  ["owtrackers_qc_criteria_v1", "quality_criteria"],
  ["owtrackers_qc_records_v2", "quality_records"],
  ["owtrackers_correction_requests_v2", "correction_requests"],
  ["owtrackers_audit_logs_v2", "legacy_audit_logs"],
  ["owtrackers_projects_v1", "projects"],
  ["owtrackers_form_templates_v1", "form_templates"],
  ["owtrackers_leaves_v1", "leaves"],
  ["owtrackers_planning_manual_rows_v1", "planning_manual_rows"],
];

function isObject(value: unknown): value is Obj {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validStoredPasswordHash(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split("$");
  const legacy = parts.length === 2 &&
    /^[a-f0-9]{32}$/i.test(parts[0]) &&
    /^[a-f0-9]{64}$/i.test(parts[1]);
  const pbkdf2 = parts.length === 4 &&
    parts[0] === "pbkdf2" &&
    /^\d+$/.test(parts[1]) &&
    Number(parts[1]) >= 100000 &&
    Number(parts[1]) <= 1000000 &&
    /^[A-Za-z0-9+/]{22}==$/.test(parts[2]) &&
    /^[A-Za-z0-9+/]{43}=$/.test(parts[3]);
  return legacy || pbkdf2;
}

function normalized(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.trim() || null;
}

function ownerFor(collection: string, row: Obj): string | null {
  switch (collection) {
    case "schedules":
    case "outing_requests":
    case "activities":
    case "shift_states":
      return typeof row.userId === "string" && row.userId ? row.userId : null;
    case "quality_records":
    case "correction_requests":
    case "leaves":
      return typeof row.employeeId === "string" && row.employeeId ? row.employeeId : null;
    case "objectives":
      return row.scopeType === "employee" && typeof row.scopeId === "string" && row.scopeId
        ? row.scopeId : null;
    default:
      return null;
  }
}

/**
 * Converts the explicitly supported localStorage backup shape into a stable
 * sequence of D1 import chunks. It performs no writes and never mutates input.
 * Account password hashes remain in the internal users payload only.
 */
export function buildMigrationImportPlan(
  entries: Record<string, unknown>,
  sourceToTargetUserIds: Readonly<Record<string, string>>,
  newUserTargetIds: ReadonlySet<string>,
  chunkSize = 25,
): MigrationImportPlan {
  const issues: Array<{ code: string; path: string }> = [];
  const remapping = remapMigrationUserIds(entries, sourceToTargetUserIds);
  issues.push(...remapping.issues.map((issue) => ({ code: issue.code, path: issue.path })));
  const normalizedEntries = remapping.entries;
  const mappedTargetIds = new Set(Object.values(sourceToTargetUserIds));
  if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > 100) {
    return { valid: false, totalRecordCount: 0, chunks: [], countsByCollection: {}, issues: [{ code: "INVALID_CHUNK_SIZE", path: "chunkSize" }] };
  }

  const grouped = new Map<string, { target: MigrationImportTarget; collection: string; records: MigrationImportRecord[] }>();
  const seenIds = new Map<string, Set<string>>();
  const add = (target: MigrationImportTarget, collection: string, record: MigrationImportRecord, path: string) => {
    const groupKey = target + ":" + collection;
    const seen = seenIds.get(groupKey) ?? new Set<string>();
    if (!record.recordId.trim()) {
      issues.push({ code: "MISSING_IMPORT_RECORD_ID", path });
      return;
    }
    if (seen.has(record.recordId)) {
      issues.push({ code: "DUPLICATE_IMPORT_RECORD_ID", path });
      return;
    }
    seen.add(record.recordId);
    seenIds.set(groupKey, seen);
    const group = grouped.get(groupKey) ?? { target, collection, records: [] };
    group.records.push(record);
    grouped.set(groupKey, group);
  };

  const accountsValue = normalizedEntries[USER_KEY];
  if (!Array.isArray(accountsValue) || accountsValue.length === 0) {
    issues.push({ code: "ACCOUNTS_REQUIRED", path: USER_KEY });
  } else {
    accountsValue.forEach((value, index) => {
      const path = USER_KEY + "[" + index + "]";
      if (!isObject(value)) {
        issues.push({ code: "INVALID_ACCOUNT", path });
        return;
      }
      const targetId = normalized(value.id);
      if (!targetId || !mappedTargetIds.has(targetId)) {
        issues.push({ code: "ACCOUNT_MAPPING_MISSING", path });
        return;
      }
      if (!newUserTargetIds.has(targetId)) return; // Existing users, including the primary admin, are never overwritten.
      if (value.isPrimaryAdmin === true) {
        issues.push({ code: "PRIMARY_ADMIN_MUST_ALREADY_EXIST", path });
        return;
      }
      const username = normalized(value.username);
      const fullName = normalized(value.fullName);
      const role = value.role;
      const status = value.accountStatus ?? "actif";
      if (!username || username.length < 2 || /\s/.test(username) || !fullName ||
          !["admin", "manager", "supervisor", "employee"].includes(String(role)) ||
          !["actif", "desactive", "archive"].includes(String(status)) ||
          !validStoredPasswordHash(value.passwordHash)) {
        issues.push({ code: "NEW_ACCOUNT_NOT_IMPORTABLE", path });
        return;
      }
      const email = normalized(value.email);
      const matricule = normalized(value.matricule);
      const profile: Obj = {};
      for (const key of [
        "jobTitle", "hireDate", "site", "teamId", "supervisorId", "plannedStart",
        "plannedEnd", "restDays", "dailyTargetDossiers", "status", "dossiersToday",
        "presenceSecondsToday", "productiveSecondsToday", "pauseSecondsToday",
      ]) {
        if (key in value) profile[key] = value[key];
      }
      const payload: Obj = {
        id: targetId,
        username,
        username_normalized: username.toLowerCase(),
        matricule,
        matricule_normalized: matricule?.toLowerCase() ?? null,
        email,
        email_normalized: email?.toLowerCase() ?? null,
        full_name: fullName,
        role,
        account_status: status,
        is_primary_admin: 0,
        password_hash: value.passwordHash,
        profile_json: JSON.stringify(profile),
      };
      add("users", "users", { recordId: targetId, ownerUserId: null, payload }, path);
    });
  }

  for (const [sourceKey, collection] of ARRAY_COLLECTIONS) {
    const value = normalizedEntries[sourceKey];
    if (value === undefined) continue;
    if (!Array.isArray(value)) {
      issues.push({ code: "INVALID_COLLECTION", path: sourceKey });
      continue;
    }
    value.forEach((item, index) => {
      const path = sourceKey + "[" + index + "]";
      if (!isObject(item)) {
        issues.push({ code: "INVALID_RECORD", path });
        return;
      }
      // Local schedules are keyed by userId and intentionally have no id field.
      const recordId = collection === "schedules"
        ? normalized(item.userId)
        : normalized(item.id);
      if (!recordId) {
        issues.push({ code: collection === "schedules" ? "SCHEDULE_USER_ID_REQUIRED" : "INVALID_RECORD", path });
        return;
      }
      const ownerUserId = ownerFor(collection, item);
      if (["schedules", "outing_requests", "quality_records", "correction_requests", "leaves"].includes(collection) && !ownerUserId) {
        issues.push({ code: "RECORD_OWNER_MISSING", path });
        return;
      }
      if (collection === "objectives" && item.scopeType === "employee" && !ownerUserId) {
        issues.push({ code: "OBJECTIVE_OWNER_MISSING", path });
        return;
      }
      add("app_records", collection, {
        recordId,
        ownerUserId,
        payload: { ...item },
      }, path);
    });
  }

  const activitiesPrefix = "owtrackers_activities_v3_";
  for (const key of Object.keys(normalizedEntries).filter((item) => item.startsWith(activitiesPrefix)).sort()) {
    const value = normalizedEntries[key];
    if (!Array.isArray(value)) {
      issues.push({ code: "INVALID_ACTIVITIES", path: key });
      continue;
    }
    value.forEach((item, index) => {
      const path = key + "[" + index + "]";
      if (!isObject(item) || typeof item.id !== "string" || !item.id || typeof item.userId !== "string" || !item.userId) {
        issues.push({ code: "INVALID_ACTIVITY", path });
        return;
      }
      add("app_records", "activities", {
        recordId: item.id,
        ownerUserId: item.userId,
        payload: { ...item },
      }, path);
    });
  }

  const shiftPrefix = "owtrackers_shift_v2_";
  for (const key of Object.keys(normalizedEntries).filter((item) => item.startsWith(shiftPrefix)).sort()) {
    const value = normalizedEntries[key];
    const ownerId = key.slice(shiftPrefix.length);
    if (!isObject(value) || typeof value.userId !== "string" || value.userId !== ownerId) {
      issues.push({ code: "INVALID_SHIFT_OWNER", path: key });
      continue;
    }
    add("app_records", "shift_states", {
      recordId: ownerId,
      ownerUserId: ownerId,
      payload: { ...value },
    }, key);
  }

  const adminConfig = normalizedEntries.owtrackers_admin_config_v1;
  if (adminConfig !== undefined) {
    if (!isObject(adminConfig)) issues.push({ code: "INVALID_ADMIN_CONFIG", path: "owtrackers_admin_config_v1" });
    else add("app_records", "admin_config", {
      recordId: "__global__",
      ownerUserId: null,
      payload: { ...adminConfig, id: "__global__" },
    }, "owtrackers_admin_config_v1");
  }

  const companyTaskMap = normalizedEntries.owtrackers_company_task_map_v1;
  if (companyTaskMap !== undefined) {
    if (!isObject(companyTaskMap)) issues.push({ code: "INVALID_COMPANY_TASK_MAP", path: "owtrackers_company_task_map_v1" });
    else for (const [companyId, taskIds] of Object.entries(companyTaskMap).sort(([a], [b]) => a.localeCompare(b))) {
      if (!Array.isArray(taskIds) || taskIds.some((id) => typeof id !== "string" || !id)) {
        issues.push({ code: "INVALID_COMPANY_TASK_MAP_ENTRY", path: "owtrackers_company_task_map_v1." + companyId });
        continue;
      }
      add("app_records", "company_task_map", {
        recordId: companyId,
        ownerUserId: null,
        payload: { id: companyId, taskIds: [...taskIds] },
      }, "owtrackers_company_task_map_v1." + companyId);
    }
  }

  const dayCounts = normalizedEntries.owtrackers_planning_day_counts_v1;
  if (dayCounts !== undefined) {
    if (!isObject(dayCounts)) issues.push({ code: "INVALID_PLANNING_DAY_COUNTS", path: "owtrackers_planning_day_counts_v1" });
    else for (const [date, count] of Object.entries(dayCounts).sort(([a], [b]) => a.localeCompare(b))) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
        issues.push({ code: "INVALID_PLANNING_DAY_COUNT", path: "owtrackers_planning_day_counts_v1." + date });
        continue;
      }
      add("app_records", "planning_day_counts", {
        recordId: date,
        ownerUserId: null,
        payload: { id: date, count },
      }, "owtrackers_planning_day_counts_v1." + date);
    }
  }

  const supervisorPermissions = normalizedEntries.owtrackers_supervisor_perms_v1;
  if (supervisorPermissions !== undefined) {
    if (!Array.isArray(supervisorPermissions) ||
        supervisorPermissions.some((permission) => typeof permission !== "string" || !VALID_STORED_SUPERVISOR_PERMISSIONS.has(permission)) ||
        new Set(supervisorPermissions).size !== supervisorPermissions.length) {
      issues.push({ code: "INVALID_SUPERVISOR_PERMISSIONS", path: "owtrackers_supervisor_perms_v1" });
    } else {
      for (const permission of SUPERVISOR_PERMISSIONS) {
        add("supervisor_permissions", "supervisor_permissions", {
          recordId: permission,
          ownerUserId: null,
          payload: { permission, enabled: supervisorPermissions.includes(permission) ? 1 : 0 },
        }, "owtrackers_supervisor_perms_v1");
      }
    }
  }

  const planningAccess = normalizedEntries.owtrackers_planning_access_users_v1;
  if (planningAccess !== undefined) {
    if (!Array.isArray(planningAccess) || planningAccess.some((id) => typeof id !== "string" || !id) ||
        new Set(planningAccess).size !== planningAccess.length) {
      issues.push({ code: "INVALID_PLANNING_ACCESS", path: "owtrackers_planning_access_users_v1" });
    } else {
      planningAccess.forEach((sourceId, index) => {
        const targetId = sourceId as string;
        if (!mappedTargetIds.has(targetId)) {
          issues.push({ code: "PLANNING_ACCESS_USER_UNMAPPED", path: "owtrackers_planning_access_users_v1[" + index + "]" });
          return;
        }
        add("planning_access", "planning_access", {
          recordId: targetId,
          ownerUserId: targetId,
          payload: { userId: targetId, enabled: 1 },
        }, "owtrackers_planning_access_users_v1[" + index + "]");
      });
    }
  }

  const chunks: MigrationImportChunk[] = [];
  const countsByCollection: Record<string, number> = {};
  for (const [groupKey, group] of grouped) {
    countsByCollection[groupKey] = group.records.length;
    for (let start = 0, chunkIndex = 0; start < group.records.length; start += chunkSize, chunkIndex += 1) {
      chunks.push({
        chunkKey: group.target + ":" + group.collection + ":" + chunkIndex,
        target: group.target,
        collection: group.collection,
        chunkIndex,
        records: group.records.slice(start, start + chunkSize),
      });
    }
  }

  const totalRecordCount = chunks.reduce((total, chunk) => total + chunk.records.length, 0);
  return { valid: issues.length === 0, totalRecordCount, chunks, countsByCollection, issues };
}
