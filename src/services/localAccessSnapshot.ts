import { BASE_ROLE_PERMISSIONS, CONFIGURABLE_SUPERVISOR_PERMISSIONS } from "../core/permissions";
import type { LocalStorageReader } from "./localDataSnapshot";

/**
 * Read the two access stores independently from business collections.
 * This module never calls storageService getters and never writes localStorage.
 */
export interface LocalAccessSnapshot {
  supervisorPermissions: string[] | undefined;
  planningAccessUserIds: string[] | undefined;
  issues: Array<{ code: string }>;
}

const SUPERVISOR_PERMISSIONS_KEY = "owtrackers_supervisor_perms_v1";
const PLANNING_ACCESS_USERS_KEY = "owtrackers_planning_access_users_v1";

function readStringArray(storage: LocalStorageReader, key: string): string[] | undefined {
  const raw = storage.getItem(key);
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value) ||
        !value.every((item) => typeof item === "string" && item.trim().length > 0) ||
        new Set(value).size !== value.length) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

/**
 * Local legacy storage may contain the fixed supervisor role permissions as
 * well as configurable options. The Worker endpoint exposes only configurable
 * options, so project the local value to that same comparable set.
 */
function normalizeSupervisorPermissions(value: string[] | undefined): string[] | undefined {
  if (!value) return undefined;
  const configurable = new Set<string>(CONFIGURABLE_SUPERVISOR_PERMISSIONS);
  const inherited = new Set<string>(
    BASE_ROLE_PERMISSIONS.supervisor.filter((permission) => !configurable.has(permission))
  );
  if (value.some((permission) => !configurable.has(permission) && !inherited.has(permission))) {
    return undefined;
  }
  return value.filter((permission) => configurable.has(permission)).sort();
}

/**
 * Missing supervisor permissions use the same BASE_ROLE_PERMISSIONS.supervisor
 * fallback as storageService.getSupervisorPermissions(). Missing planning
 * access uses the getter's empty-list fallback. Present malformed keys remain
 * incomplete; no implicit default is substituted for corrupt stored data.
 */
export function readLocalAccessSnapshot(
  storage: LocalStorageReader,
  sourceToTargetUserIds?: Readonly<Record<string, string>>,
): LocalAccessSnapshot {
  const issues: Array<{ code: string }> = [];
  const rawSupervisor = storage.getItem(SUPERVISOR_PERMISSIONS_KEY);
  const supervisorPermissions = normalizeSupervisorPermissions(
    rawSupervisor === null
      ? [...BASE_ROLE_PERMISSIONS.supervisor]
      : readStringArray(storage, SUPERVISOR_PERMISSIONS_KEY)
  );
  const rawPlanning = storage.getItem(PLANNING_ACCESS_USERS_KEY);
  const localPlanningIds = rawPlanning === null
    ? []
    : readStringArray(storage, PLANNING_ACCESS_USERS_KEY);

  if (!supervisorPermissions) issues.push({ code: "LOCAL_SUPERVISOR_PERMISSIONS_INCOMPLETE" });
  if (!localPlanningIds) issues.push({ code: "LOCAL_PLANNING_ACCESS_INCOMPLETE" });

  let planningAccessUserIds: string[] | undefined;
  if (localPlanningIds) {
    if (!sourceToTargetUserIds) {
      if (localPlanningIds.length === 0) {
        planningAccessUserIds = [];
      } else {
        issues.push({ code: "LOCAL_PLANNING_ACCESS_MAPPING_REQUIRED" });
      }
    } else {
      const mapped = localPlanningIds.map((id) => sourceToTargetUserIds[id]);
      if (mapped.some((id) => typeof id !== "string" || !id.trim())) {
        issues.push({ code: "LOCAL_PLANNING_ACCESS_USER_UNMAPPED" });
      } else if (new Set(mapped).size !== mapped.length) {
        issues.push({ code: "DUPLICATE_MAPPED_LOCAL_PLANNING_ACCESS_USER" });
      } else {
        planningAccessUserIds = mapped.sort();
      }
    }
  }

  return {
    supervisorPermissions,
    planningAccessUserIds,
    issues,
  };
}
