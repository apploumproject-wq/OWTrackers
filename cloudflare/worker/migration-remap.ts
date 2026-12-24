export type MigrationEntries = Record<string, unknown>;

export interface UserIdRemapIssue {
  code: string;
  path: string;
  sourceUserId?: string;
}

export interface UserIdRemapResult {
  valid: boolean;
  entries: MigrationEntries;
  remappedUserCount: number;
  issues: UserIdRemapIssue[];
}

type JsonObject = Record<string, unknown>;

const ACCOUNT_KEY = "owtrackers_accounts_v2";
const TEAM_KEY = "owtrackers_teams_v2";
const SHIFT_PREFIX = "owtrackers_shift_v2_";
const ACTIVITIES_PREFIX = "owtrackers_activities_v3_";

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Rewrites only explicitly modelled user references in a local backup.
 * Business record IDs and non-user identifiers are preserved.
 * This is a pure dry-run transformation: the input is never mutated.
 */
export function remapMigrationUserIds(
  sourceEntries: MigrationEntries,
  sourceToTargetUserIds: Readonly<Record<string, string>>,
): UserIdRemapResult {
  const issues: UserIdRemapIssue[] = [];
  const mapping = new Map<string, string>();
  const targetOwners = new Map<string, string>();
  for (const [sourceId, targetId] of Object.entries(sourceToTargetUserIds)) {
    if (!sourceId.trim() || !targetId.trim()) {
      issues.push({ code: "EMPTY_USER_MAPPING", path: sourceId || "(empty)", sourceUserId: sourceId });
    } else if (mapping.has(sourceId)) {
      issues.push({ code: "DUPLICATE_USER_MAPPING", path: sourceId, sourceUserId: sourceId });
    } else if (targetOwners.has(targetId) && targetOwners.get(targetId) !== sourceId) {
      issues.push({ code: "DUPLICATE_TARGET_USER_MAPPING", path: targetId, sourceUserId: sourceId });
    } else {
      mapping.set(sourceId, targetId);
      targetOwners.set(targetId, sourceId);
    }
  }

  const remapRequired = (value: unknown, path: string): string => {
    if (typeof value !== "string" || !value.trim()) {
      issues.push({ code: "REQUIRED_USER_REFERENCE_MISSING", path });
      return typeof value === "string" ? value : "";
    }
    const target = mapping.get(value);
    if (!target) {
      issues.push({ code: "UNMAPPED_USER_REFERENCE", path, sourceUserId: value });
      return value;
    }
    return target;
  };

  const remapOptional = (value: unknown, path: string): unknown => {
    if (value === undefined || value === null || value === "") return value;
    if (typeof value !== "string") {
      issues.push({ code: "INVALID_OPTIONAL_USER_REFERENCE", path });
      return value;
    }
    const target = mapping.get(value);
    if (!target) {
      issues.push({ code: "UNMAPPED_USER_REFERENCE", path, sourceUserId: value });
      return value;
    }
    return target;
  };

  const out: MigrationEntries = clone(sourceEntries);

  const accounts = out[ACCOUNT_KEY];
  if (Array.isArray(accounts)) {
    out[ACCOUNT_KEY] = accounts.map((value, index) => {
      if (!isObject(value)) {
        issues.push({ code: "INVALID_ACCOUNT_RECORD", path: `${ACCOUNT_KEY}[${index}]` });
        return value;
      }
      const row = { ...value };
      row.id = remapRequired(row.id, `${ACCOUNT_KEY}[${index}].id`);
      if ("supervisorId" in row) row.supervisorId = remapOptional(row.supervisorId, `${ACCOUNT_KEY}[${index}].supervisorId`);
      return row;
    });
  }

  const teams = out[TEAM_KEY];
  if (Array.isArray(teams)) {
    out[TEAM_KEY] = teams.map((value, index) => {
      if (!isObject(value)) {
        issues.push({ code: "INVALID_TEAM_RECORD", path: `${TEAM_KEY}[${index}]` });
        return value;
      }
      return { ...value, supervisorId: remapRequired(value.supervisorId, `${TEAM_KEY}[${index}].supervisorId`) };
    });
  }

  const remapCollection = (
    key: string,
    requiredFields: readonly string[],
    optionalFields: readonly string[] = [],
  ) => {
    const value = out[key];
    if (value === undefined) return;
    if (!Array.isArray(value)) {
      issues.push({ code: "INVALID_COLLECTION", path: key });
      return;
    }
    out[key] = value.map((item, index) => {
      if (!isObject(item)) {
        issues.push({ code: "INVALID_RECORD", path: `${key}[${index}]` });
        return item;
      }
      const row = { ...item };
      for (const field of requiredFields) row[field] = remapRequired(row[field], `${key}[${index}].${field}`);
      for (const field of optionalFields) {
        if (field in row) row[field] = remapOptional(row[field], `${key}[${index}].${field}`);
      }
      return row;
    });
  };

  remapCollection("owtrackers_schedules_v2", ["userId"]);
  remapCollection("owtrackers_outing_requests_v2", ["userId"], ["reviewedBy"]);
  remapCollection("owtrackers_qc_records_v2", ["employeeId"]);
  remapCollection("owtrackers_correction_requests_v2", ["employeeId"], ["reviewedBy"]);

  const leavesKey = "owtrackers_leaves_v1";
  const leaves = out[leavesKey];
  if (leaves !== undefined) {
    if (!Array.isArray(leaves)) issues.push({ code: "INVALID_COLLECTION", path: leavesKey });
    else out[leavesKey] = leaves.map((item, index) => {
      if (!isObject(item)) {
        issues.push({ code: "INVALID_RECORD", path: `${leavesKey}[${index}]` });
        return item;
      }
      const row: JsonObject = {
        ...item,
        employeeId: remapRequired(item.employeeId, `${leavesKey}[${index}].employeeId`),
        createdById: remapRequired(item.createdById, `${leavesKey}[${index}].createdById`),
      };
      if ("updatedById" in row) row.updatedById = remapOptional(row.updatedById, `${leavesKey}[${index}].updatedById`);
      if (Array.isArray(item.history)) {
        row.history = item.history.map((trace, traceIndex) => {
          if (!isObject(trace)) {
            issues.push({ code: "INVALID_RECORD", path: `${leavesKey}[${index}].history[${traceIndex}]` });
            return trace;
          }
          return { ...trace, actorId: remapRequired(trace.actorId, `${leavesKey}[${index}].history[${traceIndex}].actorId`) };
        });
      }
      return row;
    });
  }

  const objectivesKey = "owtrackers_objectives_v2";
  const objectives = out[objectivesKey];
  if (objectives !== undefined) {
    if (!Array.isArray(objectives)) issues.push({ code: "INVALID_COLLECTION", path: objectivesKey });
    else out[objectivesKey] = objectives.map((item, index) => {
      if (!isObject(item) || item.scopeType !== "employee") return item;
      return { ...item, scopeId: remapRequired(item.scopeId, `${objectivesKey}[${index}].scopeId`) };
    });
  }

  const projectsKey = "owtrackers_projects_v1";
  const projects = out[projectsKey];
  if (projects !== undefined) {
    if (!Array.isArray(projects)) issues.push({ code: "INVALID_COLLECTION", path: projectsKey });
    else out[projectsKey] = projects.map((item, index) => {
      if (!isObject(item)) {
        issues.push({ code: "INVALID_RECORD", path: `${projectsKey}[${index}]` });
        return item;
      }
      const row: JsonObject = { ...item };
      for (const field of ["addedEmployeeIds", "excludedEmployeeIds"] as const) {
        const ids = item[field];
        if (ids === undefined) continue;
        if (!Array.isArray(ids)) {
          issues.push({ code: "INVALID_USER_ID_LIST", path: `${projectsKey}[${index}].${field}` });
          continue;
        }
        row[field] = ids.map((id, idIndex) => remapRequired(id, `${projectsKey}[${index}].${field}[${idIndex}]`));
      }
      if (Array.isArray(item.formVersions)) {
        row.formVersions = item.formVersions.map((version, versionIndex) => {
          if (!isObject(version) || !("publishedById" in version)) return version;
          return { ...version, publishedById: remapRequired(version.publishedById, `${projectsKey}[${index}].formVersions[${versionIndex}].publishedById`) };
        });
      }
      return row;
    });
  }

  // Per-user storage keys are part of the identity: remap the suffix and the
  // embedded owner, then reject key collisions instead of merging silently.
  for (const prefix of [SHIFT_PREFIX, ACTIVITIES_PREFIX]) {
    for (const [key, value] of Object.entries(out)) {
      if (!key.startsWith(prefix)) continue;
      const sourceOwnerId = key.slice(prefix.length);
      const targetOwnerId = remapRequired(sourceOwnerId, `${key} (storage owner)`);
      const nextKey = prefix + targetOwnerId;
      if (nextKey !== key) {
        if (Object.prototype.hasOwnProperty.call(out, nextKey)) {
          issues.push({ code: "USER_STORAGE_KEY_COLLISION", path: nextKey, sourceUserId: sourceOwnerId });
          continue;
        }
        delete out[key];
        out[nextKey] = value;
      }
      if (prefix === SHIFT_PREFIX) {
        if (!isObject(value)) {
          issues.push({ code: "INVALID_SHIFT_STATE", path: nextKey });
        } else {
          const shift = { ...value, userId: remapRequired(value.userId, `${key}.userId`) };
          if (shift.userId !== targetOwnerId) issues.push({ code: "SHIFT_OWNER_MISMATCH", path: nextKey });
          out[nextKey] = shift;
        }
      } else if (Array.isArray(value)) {
        out[nextKey] = value.map((activity, index) => {
          if (!isObject(activity)) {
            issues.push({ code: "INVALID_ACTIVITY_RECORD", path: `${key}[${index}]` });
            return activity;
          }
          const remappedId = remapRequired(activity.userId, `${key}[${index}].userId`);
          if (remappedId !== targetOwnerId) issues.push({ code: "ACTIVITY_OWNER_MISMATCH", path: `${key}[${index}]` });
          return { ...activity, userId: remappedId };
        });
      } else {
        issues.push({ code: "INVALID_ACTIVITY_COLLECTION", path: nextKey });
      }
    }
  }

  const planningAccessKey = "owtrackers_planning_access_users_v1";
  const planningAccess = out[planningAccessKey];
  if (planningAccess !== undefined) {
    if (!Array.isArray(planningAccess)) {
      issues.push({ code: "INVALID_PLANNING_ACCESS_LIST", path: planningAccessKey });
    } else {
      out[planningAccessKey] = planningAccess.map((id, index) =>
        remapRequired(id, `${planningAccessKey}[${index}]`),
      );
    }
  }

  // Supervisor permissions are global permission strings, not user IDs.
  return {
    valid: issues.length === 0,
    entries: out,
    remappedUserCount: mapping.size,
    issues,
  };
}
