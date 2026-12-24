export type AccessRole = "admin" | "manager" | "supervisor" | "employee";
export interface PermissionRow {
  permission: string;
  enabled: number;
}

const SUPERVISOR_CONFIGURABLE = [
  "manage:employees",
  "manage:schedules",
  "manage:quality",
  "view:objectives_stats",
  "approve:outings",
  "export:reports",
] as const;

const SUPERVISOR_DEFAULTS = [
  "manage:employees",
  "manage:schedules",
  "manage:quality",
  "view:objectives_stats",
  "approve:outings",
] as const;

const BASE_PERMISSIONS: Record<Exclude<AccessRole, "supervisor">, readonly string[]> = {
  employee: [
    "view:own_dashboard",
    "execute:treatments",
    "view:own_activities",
    "view:own_history",
    "view:own_stats",
    "view:own_profile",
  ],
  manager: [
    "view:own_profile",
    "view:management_dashboard",
    "manage:employees",
    "manage:teams",
    "view:projects",
    "manage:projects",
    "manage:schedules",
    "manage:leaves",
    "manage:quality",
    "view:objectives_stats",
    "export:reports",
    "approve:outings",
  ],
  admin: [
    "view:own_profile",
    "view:management_dashboard",
    "manage:employees",
    "manage:teams",
    "view:projects",
    "manage:projects",
    "manage:schedules",
    "manage:leaves",
    "manage:quality",
    "view:objectives_stats",
    "export:reports",
    "manage:settings_permissions",
    "approve:outings",
  ],
};

export function resolveEffectivePermissions(
  role: AccessRole,
  configuredSupervisorRows: readonly PermissionRow[],
): string[] {
  if (role !== "supervisor") return [...BASE_PERMISSIONS[role]];

  // No rows means no administrator customization has ever been saved.
  // A populated table containing only disabled rows means explicit denial.
  const selected = configuredSupervisorRows.length
    ? configuredSupervisorRows
        .filter((row) => row.enabled === 1 && SUPERVISOR_CONFIGURABLE.includes(row.permission as typeof SUPERVISOR_CONFIGURABLE[number]))
        .map((row) => row.permission)
    : [...SUPERVISOR_DEFAULTS];

  return [...new Set([
    "view:own_profile",
    "view:management_dashboard",
    "manage:leaves",
    "view:projects",
    ...selected,
  ])];
}

export function canAccessPlanning(role: AccessRole, enabled: number | null | undefined): boolean {
  return role === "admin" || enabled === 1;
}
