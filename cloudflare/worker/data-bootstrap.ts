import type { ResolvedDataScope, ScopeRole } from "./data-scope";

export interface BootstrapAccount {
  id: string;
  role: ScopeRole;
  accountStatus: string;
  teamId?: string | null;
  supervisorId?: string | null;
  matricule?: string | null;
}

export interface BootstrapActor {
  id: string;
  role: ScopeRole;
  scope: ResolvedDataScope;
  permissions: ReadonlySet<string>;
  planningAllowed: boolean;
  accessibleProjectIds: ReadonlySet<string>;
  qualityProjectIds: ReadonlySet<string>;
  accounts: readonly BootstrapAccount[];
}

type JsonRecord = Record<string, unknown>;

function object(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function id(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function ownerIsVisible(actor: BootstrapActor, ownerId: unknown): boolean {
  const owner = id(ownerId);
  return Boolean(owner && actor.scope.userIds.has(owner));
}

function teamIsVisible(actor: BootstrapActor, teamId: unknown): boolean {
  const team = id(teamId);
  return Boolean(team && actor.scope.teamIds.has(team));
}


export function resolveAccessibleProjectIds(
  actor: { id: string; role: ScopeRole; teamId?: string | null },
  projects: readonly unknown[],
  accounts: readonly BootstrapAccount[],
  teams: readonly { id: string; supervisorId: string }[],
  activeSupervisorProjectsOnly = false,
): ReadonlySet<string> {
  const account = accounts.find((item) => item.id === actor.id && item.accountStatus === "actif");
  if (!account) return new Set();
  const validProjects = projects.map(object).filter((row): row is JsonRecord => row !== null);
  if (actor.role === "admin" || actor.role === "manager") {
    return new Set(validProjects.map((row) => id(row.id)).filter((value): value is string => value !== null));
  }

  const isAssigned = (employee: BootstrapAccount, project: JsonRecord): boolean => {
    const added = Array.isArray(project.addedEmployeeIds) && project.addedEmployeeIds.includes(employee.id);
    const excluded = Array.isArray(project.excludedEmployeeIds) && project.excludedEmployeeIds.includes(employee.id);
    const teamIds = Array.isArray(project.assignedTeamIds) ? project.assignedTeamIds : [];
    return added || Boolean(employee.teamId && teamIds.includes(employee.teamId) && !excluded);
  };

  if (actor.role === "employee") {
    return new Set(validProjects
      .filter((project) => project.active === true && isAssigned(account, project))
      .map((project) => id(project.id))
      .filter((value): value is string => value !== null));
  }

  const supervisedTeamIds = new Set([
    ...(actor.teamId ? [actor.teamId] : []),
    ...teams.filter((team) => team.supervisorId === actor.id).map((team) => team.id),
  ]);
  const supervisedEmployees = accounts.filter((employee) =>
    employee.accountStatus === "actif" &&
    employee.role === "employee" &&
    (Boolean(employee.teamId && supervisedTeamIds.has(employee.teamId)) || employee.supervisorId === actor.id)
  );
  return new Set(validProjects.filter((project) => {
    if (activeSupervisorProjectsOnly && project.active !== true) return false;
    const assignedTeam = Array.isArray(project.assignedTeamIds) &&
      project.assignedTeamIds.some((teamId) => supervisedTeamIds.has(String(teamId)));
    return assignedTeam || isAssigned(account, project) ||
      supervisedEmployees.some((employee) => isAssigned(employee, project));
  }).map((project) => id(project.id)).filter((value): value is string => value !== null));
}

function projectIsVisible(actor: BootstrapActor, row: JsonRecord): boolean {
  const projectId = id(row.id);
  if (!projectId) return false;
  if (actor.role === "admin" || actor.role === "manager") return true;
  if (actor.role === "supervisor") return actor.accessibleProjectIds.has(projectId);
  if (row.active !== true) return false;

  const assigned = Array.isArray(row.addedEmployeeIds) && row.addedEmployeeIds.includes(actor.id);
  const excluded = Array.isArray(row.excludedEmployeeIds) && row.excludedEmployeeIds.includes(actor.id);
  const teamIds = Array.isArray(row.assignedTeamIds) ? row.assignedTeamIds : [];
  const account = actor.accounts.find((item) => item.id === actor.id);
  const teamAssigned = Boolean(account?.teamId && teamIds.includes(account.teamId) && !excluded);
  return assigned || teamAssigned;
}

/**
 * Collection allowlist and row-level filtering for the read-only bootstrap.
 * Unknown collections fail closed. This function never mutates source records.
 */
export function filterBootstrapCollection(
  collection: string,
  values: readonly unknown[],
  actor: BootstrapActor,
): unknown[] {
  const rows = values.filter((value) => object(value) !== null);
  const all = actor.role === "admin" || actor.role === "manager";

  switch (collection) {
    // Reference data used by employee and management screens.
    case "admin_config":
    case "companies":
    case "tasks":
    case "company_task_map":
    case "reference_times":
    case "quality_criteria":
    case "form_templates":
      return rows;

    case "teams":
      return all ? rows : rows.filter((value) => teamIsVisible(actor, object(value)?.id));

    case "activities":
      return all ? rows : rows.filter((value) => ownerIsVisible(actor, object(value)?.userId));

    case "shift_states":
      return all ? rows : rows.filter((value) => ownerIsVisible(actor, object(value)?.userId));

    case "schedules":
      if (!actor.planningAllowed) return [];
      return all ? rows : rows.filter((value) => {
        const row = object(value)!;
        return ownerIsVisible(actor, row.userId) || teamIsVisible(actor, row.teamId);
      });

    case "outing_requests":
      if (all) return rows;
      if (actor.role === "supervisor" && actor.permissions.has("approve:outings")) {
        return rows.filter((value) => ownerIsVisible(actor, object(value)?.userId));
      }
      return rows.filter((value) => object(value)?.userId === actor.id);

    case "leaves":
      if (all) return rows;
      if (actor.role === "employee") {
        return rows.filter((value) => object(value)?.employeeId === actor.id);
      }
      if (actor.role !== "supervisor" || !actor.permissions.has("manage:leaves")) return [];
      return rows.filter((value) => ownerIsVisible(actor, object(value)?.employeeId));

    case "correction_requests":
      if (all) return rows;
      if (actor.role === "employee") {
        return rows.filter((value) => object(value)?.employeeId === actor.id);
      }
      if (actor.role !== "supervisor" || !actor.permissions.has("manage:quality")) return [];
      return rows.filter((value) => ownerIsVisible(actor, object(value)?.employeeId));

    case "quality_records":
      if (actor.role === "admin" || actor.role === "manager") return rows;
      if (actor.role === "employee") {
        return rows.filter((value) => object(value)?.employeeId === actor.id);
      }
      if (!actor.permissions.has("manage:quality")) return [];
      return rows.filter((value) => {
        const row = object(value)!;
        return Boolean(row.projectId && actor.qualityProjectIds.has(String(row.projectId)));
      });

    case "projects":
      return rows.filter((value) => projectIsVisible(actor, object(value)!));

    case "objectives":
      if (all) return rows;
      if (actor.role === "employee") {
        return rows.filter((value) => {
          const row = object(value)!;
          return row.scopeType === "employee" && row.scopeId === actor.id;
        });
      }
      if (!actor.permissions.has("view:objectives_stats")) return [];
      return rows.filter((value) => {
        const row = object(value)!;
        return row.scopeType === "employee"
          ? actor.scope.userIds.has(String(row.scopeId ?? ""))
          : row.scopeType === "team" && actor.scope.teamIds.has(String(row.scopeId ?? ""));
      });

    case "planning_manual_rows": {
      if (!actor.planningAllowed) return [];
      if (all) return rows;
      const visibleMatricules = new Set(actor.accounts
        .filter((account) => actor.scope.userIds.has(account.id) && account.matricule)
        .map((account) => account.matricule));
      return rows.filter((value) => visibleMatricules.has(object(value)?.matricule as string));
    }

    // Aggregate planning counts and administration/security data are not
    // exposed to non-admin users through the generic bootstrap.
    case "planning_day_counts":
      return actor.planningAllowed ? rows : [];

    case "audit_logs":
    case "legacy_audit_logs":
    case "supervisor_permissions":
    case "planning_access":
      return actor.role === "admin" ? rows : [];

    default:
      return [];
  }
}
