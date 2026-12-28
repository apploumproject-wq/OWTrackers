/**
 * Read-only reconciliation for accounts and access settings.
 *
 * Only explicitly allowlisted business fields are compared. Credentials,
 * password hashes, sessions, tokens and secret material are never read or returned.
 */

type JsonObject = Record<string, unknown>;

export interface AccountComparisonInput {
  localAccounts: readonly JsonObject[];
  cloudflareAccounts: readonly JsonObject[];
  sourceToTargetUserIds: Readonly<Record<string, string>>;
  localSupervisorPermissions: readonly string[];
  cloudflareSupervisorPermissions: readonly string[];
  localPlanningAccessUserIds: readonly string[];
  cloudflarePlanningAccessUserIds: readonly string[];
}

export interface ReconciliationIssue {
  code: string;
  id?: string;
  field?: string;
}

export interface AccountAccessComparison {
  complete: boolean;
  accounts: {
    localCount: number;
    cloudflareCount: number;
    matched: number;
    missingInCloudflare: string[];
    extraInCloudflare: string[];
    different: Array<{ id: string; fields: string[] }>;
    primaryAdmin: { localCount: number; cloudflareCount: number; mappingMatches: boolean };
  };
  supervisorPermissions: { equal: boolean; missingInCloudflare: string[]; extraInCloudflare: string[] };
  planningAccess: { equal: boolean; missingInCloudflare: string[]; extraInCloudflare: string[] };
  issues: ReconciliationIssue[];
}

const ACCOUNT_FIELDS = [
  "username", "matricule", "email", "fullName", "role", "accountStatus",
  "isPrimaryAdmin", "jobTitle", "hireDate", "site", "teamId", "supervisorId",
  "plannedStart", "plannedEnd", "restDays", "dailyTargetDossiers", "assignedProjectIds",
] as const;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify([...value].map((item) =>
    isObject(item) ? JSON.parse(stable(item)) : item
  ));
  if (isObject(value)) {
    return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])));
  }
  return JSON.stringify(value);
}

function accountProjection(account: JsonObject): Record<string, unknown> {
  return Object.fromEntries(ACCOUNT_FIELDS.map((field) => [
    field,
    field === "restDays" || field === "assignedProjectIds"
      ? Array.isArray(account[field]) ? [...account[field] as unknown[]].sort() : account[field]
      : account[field] ?? null,
  ]));
}

function setDifference(left: readonly string[], right: readonly string[]): { missing: string[]; extra: string[] } {
  const a = new Set(left);
  const b = new Set(right);
  return {
    missing: [...a].filter((item) => !b.has(item)).sort(),
    extra: [...b].filter((item) => !a.has(item)).sort(),
  };
}

function validStringList(value: readonly string[]): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item.trim().length > 0) &&
    new Set(value).size === value.length;
}

/**
 * Compare local account records with the complete admin /users result, not
 * bootstrap.users: bootstrap intentionally exposes active accounts only.
 * The caller must supply the exact, validated migration ID map.
 */
export function compareAccountsAndAccess(input: AccountComparisonInput): AccountAccessComparison {
  const issues: ReconciliationIssue[] = [];
  const localByTargetId = new Map<string, JsonObject>();
  const localAccountBySourceId = new Map<string, JsonObject>();
  const cloudById = new Map<string, JsonObject>();
  let localPrimaryAdminCount = 0;
  let cloudPrimaryAdminCount = 0;

  for (const account of input.localAccounts) {
    if (!isObject(account) || typeof account.id !== "string" || !account.id.trim()) {
      issues.push({ code: "INVALID_LOCAL_ACCOUNT" });
      continue;
    }
    if (localAccountBySourceId.has(account.id)) {
      issues.push({ code: "DUPLICATE_LOCAL_ACCOUNT", id: account.id });
      continue;
    }
    localAccountBySourceId.set(account.id, account);
    if (account.isPrimaryAdmin === true) localPrimaryAdminCount += 1;
    const targetId = input.sourceToTargetUserIds[account.id];
    if (!targetId) {
      issues.push({ code: "ACCOUNT_ID_UNMAPPED", id: account.id });
      continue;
    }
    if (localByTargetId.has(targetId)) {
      issues.push({ code: "DUPLICATE_MAPPED_LOCAL_ACCOUNT", id: targetId });
      continue;
    }

    const normalizedAccount: JsonObject = { ...account };
    const supervisorId = account.supervisorId;
    if (supervisorId !== undefined && supervisorId !== null && supervisorId !== "") {
      if (typeof supervisorId !== "string" || !supervisorId.trim()) {
        issues.push({ code: "ACCOUNT_SUPERVISOR_ID_INVALID", id: account.id, field: "supervisorId" });
      } else {
        const mappedSupervisorId = input.sourceToTargetUserIds[supervisorId];
        if (!mappedSupervisorId) {
          issues.push({ code: "ACCOUNT_SUPERVISOR_ID_UNMAPPED", id: account.id, field: "supervisorId" });
        } else {
          normalizedAccount.supervisorId = mappedSupervisorId;
        }
      }
    }
    localByTargetId.set(targetId, normalizedAccount);
  }

  for (const account of input.cloudflareAccounts) {
    if (!isObject(account) || typeof account.id !== "string" || !account.id.trim()) {
      issues.push({ code: "INVALID_CLOUDFLARE_ACCOUNT" });
      continue;
    }
    if (account.isPrimaryAdmin === true) cloudPrimaryAdminCount += 1;
    if (cloudById.has(account.id)) {
      issues.push({ code: "DUPLICATE_CLOUDFLARE_ACCOUNT", id: account.id });
      continue;
    }
    cloudById.set(account.id, account);
  }

  const missingInCloudflare: string[] = [];
  const extraInCloudflare: string[] = [];
  const different: Array<{ id: string; fields: string[] }> = [];
  let matched = 0;

  for (const [id, local] of localByTargetId) {
    const remote = cloudById.get(id);
    if (!remote) {
      missingInCloudflare.push(id);
      continue;
    }
    matched += 1;
    const left = accountProjection(local);
    const right = accountProjection(remote);
    const fields = ACCOUNT_FIELDS.filter((field) => stable(left[field]) !== stable(right[field]));
    if (fields.length) different.push({ id, fields: [...fields] });
  }
  for (const id of cloudById.keys()) if (!localByTargetId.has(id)) extraInCloudflare.push(id);

  if (localPrimaryAdminCount !== 1) issues.push({ code: "LOCAL_PRIMARY_ADMIN_COUNT" });
  if (cloudPrimaryAdminCount !== 1) issues.push({ code: "CLOUDFLARE_PRIMARY_ADMIN_COUNT" });
  const localPrimary = [...localByTargetId.entries()].find(([, account]) => account.isPrimaryAdmin === true);
  const cloudPrimary = [...cloudById.entries()].find(([, account]) => account.isPrimaryAdmin === true);
  const primaryAdminMappingMatches = Boolean(localPrimary && cloudPrimary && localPrimary[0] === cloudPrimary[0]);
  if (!primaryAdminMappingMatches) issues.push({ code: "PRIMARY_ADMIN_MAPPING_MISMATCH" });

  for (const [code, values] of [
    ["LOCAL_SUPERVISOR_PERMISSIONS_INVALID", input.localSupervisorPermissions],
    ["CLOUDFLARE_SUPERVISOR_PERMISSIONS_INVALID", input.cloudflareSupervisorPermissions],
    ["LOCAL_PLANNING_ACCESS_INVALID", input.localPlanningAccessUserIds],
    ["CLOUDFLARE_PLANNING_ACCESS_INVALID", input.cloudflarePlanningAccessUserIds],
  ] as const) {
    if (!validStringList(values)) issues.push({ code });
  }

  const permissionDiff = setDifference(input.localSupervisorPermissions, input.cloudflareSupervisorPermissions);
  const localPlanningMapped: string[] = [];
  for (const localUserId of input.localPlanningAccessUserIds) {
    const account = localAccountBySourceId.get(localUserId);
    if (!account) {
      issues.push({ code: "PLANNING_ACCESS_ACCOUNT_MISSING", id: localUserId });
      continue;
    }
    // The Worker lists active users only and administrators have Planning
    // access by role, so stale local entries for inactive users/admins are
    // not part of the comparable explicit-access set.
    if (account.accountStatus !== "actif" || account.role === "admin") continue;
    const targetId = input.sourceToTargetUserIds[localUserId];
    if (!targetId) {
      issues.push({ code: "PLANNING_ACCESS_USER_UNMAPPED", id: localUserId });
      continue;
    }
    localPlanningMapped.push(targetId);
  }
  const planningDiff = setDifference(localPlanningMapped, input.cloudflarePlanningAccessUserIds);

  missingInCloudflare.sort();
  extraInCloudflare.sort();
  different.sort((a, b) => a.id.localeCompare(b.id));
  return {
    complete: issues.length === 0,
    accounts: {
      localCount: input.localAccounts.length,
      cloudflareCount: input.cloudflareAccounts.length,
      matched,
      missingInCloudflare,
      extraInCloudflare: extraInCloudflare.sort(),
      different,
      primaryAdmin: {
        localCount: localPrimaryAdminCount,
        cloudflareCount: cloudPrimaryAdminCount,
        mappingMatches: primaryAdminMappingMatches,
      },
    },
    supervisorPermissions: {
      equal: permissionDiff.missing.length === 0 && permissionDiff.extra.length === 0,
      missingInCloudflare: permissionDiff.missing,
      extraInCloudflare: permissionDiff.extra,
    },
    planningAccess: {
      equal: planningDiff.missing.length === 0 && planningDiff.extra.length === 0,
      missingInCloudflare: planningDiff.missing,
      extraInCloudflare: planningDiff.extra,
    },
    issues,
  };
}


/**
 * Convert the Worker planning-access listing into the explicit non-admin
 * enabled-user set used by reconciliation. Administrators always have
 * planning access through their role, so their row-level enabled flag is
 * intentionally ignored.
 */
export function extractEnabledNonAdminPlanningAccessIds(
  users: readonly JsonObject[],
): { userIds: string[]; issues: ReconciliationIssue[] } {
  const issues: ReconciliationIssue[] = [];
  const userIds: string[] = [];
  const seen = new Set<string>();
  const roles = new Set(["admin", "manager", "supervisor", "employee"]);

  for (const user of users) {
    if (!isObject(user) || typeof user.id !== "string" || !user.id.trim() ||
        typeof user.role !== "string" || !roles.has(user.role) ||
        typeof user.enabled !== "boolean") {
      issues.push({ code: "INVALID_PLANNING_ACCESS_USER" });
      continue;
    }
    if (seen.has(user.id)) {
      issues.push({ code: "DUPLICATE_PLANNING_ACCESS_USER", id: user.id });
      continue;
    }
    seen.add(user.id);
    if (user.role !== "admin" && user.enabled) userIds.push(user.id);
  }

  return { userIds: userIds.sort(), issues };
}
