/**
 * Read-only reconciliation of an exported local backup against Cloudflare.
 *
 * The backup is adapted to the same Storage reader contract used by the local
 * snapshot code. No local storage is written and the remote calls are GET-only.
 */
import type { LocalMigrationBackupV1 } from "./localMigrationBackup";
import type { LocalStorageReader } from "./localDataSnapshot";
import { readLocalDataSnapshot } from "./localDataSnapshot";
import { readLocalAccessSnapshot } from "./localAccessSnapshot";
import { compareLocalSnapshotToBootstrap, type SnapshotComparison } from "./snapshotComparison";
import {
  compareAccountsAndAccess,
  extractEnabledNonAdminPlanningAccessIds,
  type AccountAccessComparison,
  type ReconciliationIssue,
} from "./accountAccessComparison";
import {
  cloudflareDataService,
  type CloudflareBootstrapResponse,
  type CloudflareManagedUser,
  type CloudflarePlanningAccessUser,
} from "./cloudflareDataService";

export interface ReconciliationDataSource {
  getBootstrap(): Promise<CloudflareBootstrapResponse>;
  getUsers(): Promise<CloudflareManagedUser[]>;
  getSupervisorPermissions(): Promise<{ allowedOptions: string[]; enabled: string[] }>;
  getPlanningAccess(): Promise<CloudflarePlanningAccessUser[]>;
}

export interface MigrationBackupReconciliation {
  status: "matched" | "different" | "incomplete";
  complete: boolean;
  data: SnapshotComparison;
  accounts: AccountAccessComparison;
  accessIssues: Array<{ code: string }>;
  planningIssues: ReconciliationIssue[];
}

function createBackupStorageReader(entries: Record<string, unknown>): LocalStorageReader {
  const keys = Object.keys(entries).sort();
  return {
    get length() {
      return keys.length;
    },
    getItem(key: string): string | null {
      if (!Object.prototype.hasOwnProperty.call(entries, key)) return null;
      const serialized = JSON.stringify(entries[key]);
      return serialized === undefined ? null : serialized;
    },
    key(index: number): string | null {
      return Number.isInteger(index) && index >= 0 ? keys[index] ?? null : null;
    },
  };
}

function isAccountRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export async function reconcileMigrationBackup(
  backup: LocalMigrationBackupV1,
  sourceToTargetUserIds: Readonly<Record<string, string>>,
  remote: ReconciliationDataSource = cloudflareDataService,
): Promise<MigrationBackupReconciliation> {
  const storage = createBackupStorageReader(backup.entries);
  const localData = readLocalDataSnapshot(storage, sourceToTargetUserIds);
  const localAccess = readLocalAccessSnapshot(storage, sourceToTargetUserIds);
  const localAccountsValue = backup.entries.owtrackers_accounts_v2;
  const localAccounts = Array.isArray(localAccountsValue)
    ? localAccountsValue.filter(isAccountRecord)
    : [];

  const [bootstrap, cloudflareAccounts, supervisorPermissions, planningUsers] = await Promise.all([
    remote.getBootstrap(),
    remote.getUsers(),
    remote.getSupervisorPermissions(),
    remote.getPlanningAccess(),
  ]);

  const data = compareLocalSnapshotToBootstrap(localData, bootstrap);
  const planning = extractEnabledNonAdminPlanningAccessIds(
    planningUsers as unknown as Array<Record<string, unknown>>,
  );
  const accounts = compareAccountsAndAccess({
    localAccounts,
    cloudflareAccounts: cloudflareAccounts as unknown as Array<Record<string, unknown>>,
    sourceToTargetUserIds,
    localSupervisorPermissions: localAccess.supervisorPermissions ?? [],
    cloudflareSupervisorPermissions: supervisorPermissions.enabled,
    localPlanningAccessUserIds: localAccess.planningAccessUserIds ?? [],
    cloudflarePlanningAccessUserIds: planning.userIds,
  });

  const accessIssues = [...localAccess.issues];
  const incomplete = data.status === "incomplete" || !accounts.complete ||
    accessIssues.length > 0 || planning.issues.length > 0;
  const different = data.status === "different" ||
    accounts.accounts.missingInCloudflare.length > 0 ||
    accounts.accounts.extraInCloudflare.length > 0 ||
    accounts.accounts.different.length > 0 ||
    !accounts.supervisorPermissions.equal ||
    !accounts.planningAccess.equal;
  const status = incomplete ? "incomplete" : different ? "different" : "matched";

  return {
    status,
    complete: status === "matched",
    data,
    accounts,
    accessIssues,
    planningIssues: planning.issues,
  };
}
