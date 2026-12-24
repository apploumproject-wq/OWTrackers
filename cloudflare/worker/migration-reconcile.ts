export type MigrationRole = "admin" | "manager" | "supervisor" | "employee";

export interface SourceMigrationAccount {
  id: string;
  username?: string | null;
  matricule?: string | null;
  email?: string | null;
  fullName?: string;
  role: string;
  isPrimaryAdmin?: boolean;
  accountStatus?: string;
  passwordHash?: string;
}

export interface DestinationMigrationAccount {
  id: string;
  username?: string | null;
  matricule?: string | null;
  email?: string | null;
  role: string;
  isPrimaryAdmin: boolean;
}

export type AccountReconciliationStatus =
  | "primary_admin_confirmation_required"
  | "match_existing"
  | "create_new"
  | "conflict";

export interface AccountReconciliationItem {
  sourceUserId: string;
  targetUserId?: string;
  status: AccountReconciliationStatus;
  reason: string;
  passwordStrategy: "preserve_destination" | "import_legacy_hash" | "reset_required";
}

export interface AccountReconciliationPlan {
  safeToPrepare: boolean;
  requiresPrimaryAdminConfirmation: boolean;
  sourceAccountCount: number;
  destinationAccountCount: number;
  primaryAdminTargetId?: string;
  items: AccountReconciliationItem[];
  errors: string[];
  warnings: string[];
}

const ROLES = new Set<MigrationRole>(["admin", "manager", "supervisor", "employee"]);

function normalize(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const result = value.trim().toLocaleLowerCase("en-US");
  return result || null;
}

function identifiers(account: { username?: string | null; matricule?: string | null; email?: string | null }) {
  return {
    username: normalize(account.username),
    matricule: normalize(account.matricule),
    email: normalize(account.email),
  };
}

function validLegacyHash(value: unknown): boolean {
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

/**
 * Produces a dry-run account mapping. It never changes either account list.
 * Primary administrator identity is always held for explicit confirmation;
 * existing destination credentials are never replaced by a local backup.
 */
export function buildAccountReconciliationPlan(
  sourceAccounts: readonly SourceMigrationAccount[],
  destinationAccounts: readonly DestinationMigrationAccount[],
): AccountReconciliationPlan {
  const errors: string[] = [];
  const warnings: string[] = [];
  const items: AccountReconciliationItem[] = [];
  const sourceIds = new Set<string>();
  const sourceIdentifierOwners = new Map<string, Set<string>>();
  const sourceLoginValueOwners = new Map<string, Set<string>>();
  const destinationById = new Map(destinationAccounts.map((account) => [account.id, account]));
  const destinationPrimaryAdmins = destinationAccounts.filter((account) => account.isPrimaryAdmin);

  if (destinationPrimaryAdmins.length !== 1) {
    errors.push(destinationPrimaryAdmins.length === 0
      ? "DESTINATION_PRIMARY_ADMIN_MISSING"
      : "DESTINATION_PRIMARY_ADMIN_AMBIGUOUS");
  }
  const sourcePrimaryAdmins = sourceAccounts.filter((account) => account.isPrimaryAdmin === true);
  if (sourcePrimaryAdmins.length !== 1) errors.push("SOURCE_PRIMARY_ADMIN_COUNT");

  for (const account of sourceAccounts) {
    if (!account.id || !account.id.trim()) errors.push("SOURCE_ACCOUNT_ID_MISSING");
    else if (sourceIds.has(account.id)) errors.push("SOURCE_ACCOUNT_ID_DUPLICATE:" + account.id);
    else sourceIds.add(account.id);

    if (!ROLES.has(account.role as MigrationRole)) errors.push("SOURCE_ACCOUNT_ROLE_INVALID:" + account.id);
    const ids = identifiers(account);
    for (const [field, value] of Object.entries(ids)) {
      if (!value) continue;
      const key = field + ":" + value;
      const owners = sourceIdentifierOwners.get(key) ?? new Set<string>();
      owners.add(account.id);
      sourceIdentifierOwners.set(key, owners);
      const loginOwners = sourceLoginValueOwners.get(value) ?? new Set<string>();
      loginOwners.add(account.id);
      sourceLoginValueOwners.set(value, loginOwners);
    }
    if (account.passwordHash && !validLegacyHash(account.passwordHash)) {
      warnings.push("PASSWORD_HASH_UNRECOGNIZED:" + account.id);
    }
    if (!account.passwordHash) warnings.push("PASSWORD_RESET_REQUIRED:" + account.id);
  }

  for (const [key, owners] of sourceIdentifierOwners) {
    if (owners.size > 1) errors.push("SOURCE_IDENTIFIER_DUPLICATE:" + key);
  }
  for (const [value, owners] of sourceLoginValueOwners) {
    if (owners.size > 1) errors.push("SOURCE_CROSS_FIELD_IDENTIFIER_COLLISION:" + value);
  }

  const primaryTarget = destinationPrimaryAdmins[0];
  for (const source of sourceAccounts) {
    const ids = identifiers(source);
    const hasPassword = validLegacyHash(source.passwordHash);
    if (source.isPrimaryAdmin === true) {
      items.push({
        sourceUserId: source.id,
        ...(primaryTarget ? { targetUserId: primaryTarget.id } : {}),
        status: "primary_admin_confirmation_required",
        reason: "PRIMARY_ADMIN_MUST_BE_CONFIRMED",
        passwordStrategy: "preserve_destination",
      });
      continue;
    }

    const candidates = new Set<string>();
    const crossFieldCollisions = new Set<string>();
    for (const [field, value] of Object.entries(ids)) {
      if (!value) continue;
      for (const target of destinationAccounts) {
        const targetIds = identifiers(target);
        if (normalize(target[field as keyof typeof ids]) === value) {
          candidates.add(target.id);
        } else if (Object.entries(targetIds).some(([targetField, targetValue]) =>
          targetField !== field && targetValue === value)) {
          crossFieldCollisions.add(target.id);
        }
      }
    }
    if (crossFieldCollisions.size > 0) {
      items.push({ sourceUserId: source.id, status: "conflict", reason: "IDENTIFIER_COLLIDES_WITH_DIFFERENT_DESTINATION_FIELD", passwordStrategy: "reset_required" });
      errors.push("ACCOUNT_CROSS_FIELD_IDENTIFIER_COLLISION:" + source.id);
      continue;
    }
    const byIdentifier = candidates.size === 1 ? destinationById.get([...candidates][0]) : undefined;
    const byId = destinationById.get(source.id);

    if (candidates.size > 1) {
      items.push({ sourceUserId: source.id, status: "conflict", reason: "IDENTIFIERS_MATCH_MULTIPLE_DESTINATION_ACCOUNTS", passwordStrategy: "reset_required" });
      errors.push("ACCOUNT_MATCH_AMBIGUOUS:" + source.id);
      continue;
    }
    if (byId && byIdentifier && byId.id !== byIdentifier.id) {
      items.push({ sourceUserId: source.id, status: "conflict", reason: "SOURCE_ID_AND_IDENTIFIERS_POINT_TO_DIFFERENT_ACCOUNTS", passwordStrategy: "reset_required" });
      errors.push("ACCOUNT_IDENTITY_CONFLICT:" + source.id);
      continue;
    }
    const match = byIdentifier ?? byId;
    if (match) {
      if (match.role !== source.role) {
        items.push({ sourceUserId: source.id, targetUserId: match.id, status: "conflict", reason: "ROLE_MISMATCH_REQUIRES_MANUAL_REVIEW", passwordStrategy: "preserve_destination" });
        errors.push("ACCOUNT_ROLE_MISMATCH:" + source.id);
        continue;
      }
      if (byId && !byIdentifier) {
        items.push({ sourceUserId: source.id, targetUserId: match.id, status: "conflict", reason: "ID_MATCH_WITHOUT_IDENTIFIER_CONFIRMATION", passwordStrategy: "preserve_destination" });
        errors.push("ACCOUNT_ID_MATCH_UNCONFIRMED:" + source.id);
        continue;
      }
      items.push({
        sourceUserId: source.id,
        targetUserId: match.id,
        status: "match_existing",
        reason: byIdentifier && byIdentifier.id !== source.id ? "MATCHED_BY_UNIQUE_IDENTIFIER" : "MATCHED_BY_ID_AND_IDENTIFIER",
        passwordStrategy: "preserve_destination",
      });
      continue;
    }

    items.push({
      sourceUserId: source.id,
      status: "create_new",
      reason: "NO_DESTINATION_ACCOUNT_MATCH",
      passwordStrategy: hasPassword ? "import_legacy_hash" : "reset_required",
    });
  }

  return {
    safeToPrepare: errors.length === 0 && items.every((item) =>
      item.status === "match_existing" ||
      (item.status === "create_new" && item.passwordStrategy === "import_legacy_hash")
    ),
    requiresPrimaryAdminConfirmation: items.some((item) => item.status === "primary_admin_confirmation_required"),
    sourceAccountCount: sourceAccounts.length,
    destinationAccountCount: destinationAccounts.length,
    ...(primaryTarget ? { primaryAdminTargetId: primaryTarget.id } : {}),
    items,
    errors,
    warnings,
  };
}
