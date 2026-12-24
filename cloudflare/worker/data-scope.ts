export type ScopeRole = "admin" | "manager" | "supervisor" | "employee";

export interface ScopeActor {
  id: string;
  role: ScopeRole;
  teamId?: string | null;
  supervisorId?: string | null;
  accountStatus?: string;
}

export interface ScopeAccount {
  id: string;
  role: ScopeRole;
  accountStatus: string;
  teamId?: string | null;
  supervisorId?: string | null;
}

export interface ScopeTeam {
  id: string;
  supervisorId: string;
}

export interface ResolvedDataScope {
  unrestricted: boolean;
  userIds: ReadonlySet<string>;
  teamIds: ReadonlySet<string>;
  allowTeamRecords: boolean;
}

/**
 * Resolve the data perimeter from persisted relationships, never from client claims.
 * Managers currently have a company-wide multi-team perimeter in the existing app.
 * Supervisors are limited to accounts whose team and account both point to them.
 */
export function resolveDataScope(
  actor: ScopeActor,
  accounts: readonly ScopeAccount[],
  teams: readonly ScopeTeam[],
): ResolvedDataScope {
  if (actor.accountStatus !== undefined && actor.accountStatus !== "actif") {
    return { unrestricted: false, userIds: new Set(), teamIds: new Set(), allowTeamRecords: false };
  }

  if (actor.role === "admin" || actor.role === "manager") {
    return {
      unrestricted: true,
      userIds: new Set(accounts.map((account) => account.id)),
      teamIds: new Set(teams.map((team) => team.id)),
      allowTeamRecords: true,
    };
  }

  if (actor.role === "employee") {
    return {
      unrestricted: false,
      userIds: new Set([actor.id]),
      teamIds: new Set(actor.teamId ? [actor.teamId] : []),
      allowTeamRecords: false,
    };
  }

  const supervisedTeams = teams.filter((team) => team.supervisorId === actor.id);
  const teamIds = new Set(supervisedTeams.map((team) => team.id));
  const userIds = new Set<string>([actor.id]);

  for (const account of accounts) {
    if (
      account.id !== actor.id &&
      account.accountStatus === "actif" &&
      account.teamId &&
      teamIds.has(account.teamId) &&
      account.supervisorId === actor.id
    ) {
      userIds.add(account.id);
    }
  }

  return { unrestricted: false, userIds, teamIds, allowTeamRecords: true };
}

export function canAccessScopedRecord(
  scope: ResolvedDataScope,
  record: { userId?: string | null; employeeId?: string | null; teamId?: string | null },
): boolean {
  if (scope.unrestricted) return true;

  const ownerId = record.userId ?? record.employeeId ?? null;
  if (ownerId) {
    if (!scope.userIds.has(ownerId)) return false;
    if (record.teamId && !scope.teamIds.has(record.teamId)) return false;
    return true;
  }

  // Team aggregates are available to supervisors, never to individual employees.
  return scope.allowTeamRecords && record.teamId !== null && record.teamId !== undefined && scope.teamIds.has(record.teamId);
}
