/**
 * Local OWTrackers backup for the Cloudflare migration.
 *
 * This exports business data only. It deliberately excludes the active
 * browser session and per-device theme preferences. Password hashes are
 * retained so existing accounts can be migrated without resetting passwords.
 * The resulting file is sensitive and must be stored securely.
 */

const STATIC_DATA_KEYS = [
  "owtrackers_admin_config_v1",
  "owtrackers_schedules_v2",
  "owtrackers_outing_requests_v2",
  "owtrackers_companies_v1",
  "owtrackers_tasks_v1",
  "owtrackers_company_task_map_v1",
  "owtrackers_accounts_v2",
  "owtrackers_teams_v2",
  "owtrackers_supervisor_perms_v1",
  "owtrackers_ref_times_v1",
  "owtrackers_objectives_v2",
  "owtrackers_qc_criteria_v1",
  "owtrackers_qc_records_v2",
  "owtrackers_correction_requests_v2",
  "owtrackers_audit_logs_v2",
  "owtrackers_projects_v1",
  "owtrackers_form_templates_v1",
  "owtrackers_leaves_v1",
  "owtrackers_planning_manual_rows_v1",
  "owtrackers_planning_day_counts_v1",
  "owtrackers_planning_access_users_v1",
] as const;

const DATA_KEY_PREFIXES = [
  "owtrackers_shift_v2_",
  "owtrackers_activities_v3_",
] as const;

export interface LocalMigrationBackupV1 {
  format: "owtrackers-local-backup";
  version: 1;
  app: "OWTrackers";
  createdAt: string;
  sourceOrigin: string;
  entries: Record<string, unknown>;
  summary: {
    keyCount: number;
    recordCount: number;
    jsonBytes: number;
  };
}

function isAllowedDataKey(key: string): boolean {
  return STATIC_DATA_KEYS.includes(key as (typeof STATIC_DATA_KEYS)[number]) ||
    DATA_KEY_PREFIXES.some((prefix) => key.startsWith(prefix) && key.length > prefix.length);
}

function countRecords(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") return Object.keys(value).length;
  return 1;
}

/**
 * Reads the explicit OWTrackers data-key allowlist. It never calls clear(),
 * removeItem(), or writes to localStorage.
 */
export function createLocalMigrationBackup(): LocalMigrationBackupV1 {
  if (typeof window === "undefined") {
    throw new Error("La sauvegarde doit être créée depuis le navigateur.");
  }

  const entries: Record<string, unknown> = {};
  const keys = new Set<string>(STATIC_DATA_KEYS);

  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key && DATA_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      keys.add(key);
    }
  }

  for (const key of keys) {
    const raw = window.localStorage.getItem(key);
    if (raw === null) continue;
    try {
      entries[key] = JSON.parse(raw) as unknown;
    } catch {
      throw new Error(`Donnée locale illisible : ${key}. Aucune donnée n'a été modifiée.`);
    }
  }

  const backupBase = {
    format: "owtrackers-local-backup" as const,
    version: 1 as const,
    app: "OWTrackers" as const,
    createdAt: new Date().toISOString(),
    sourceOrigin: window.location.origin,
    entries,
  };
  const json = JSON.stringify(backupBase, null, 2);
  const summary = {
    keyCount: Object.keys(entries).length,
    recordCount: Object.values(entries).reduce((total, value) => total + countRecords(value), 0),
    jsonBytes: new TextEncoder().encode(json).length,
  };

  return { ...backupBase, summary };
}

/**
 * Validates a backup file before a future import. Unknown keys are rejected
 * rather than silently accepted or written to browser storage.
 */
export function parseLocalMigrationBackup(raw: string): LocalMigrationBackupV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error("Le fichier sélectionné n'est pas un JSON valide.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Format de sauvegarde OWTrackers invalide.");
  }

  const candidate = parsed as Record<string, unknown>;
  if (
    candidate.format !== "owtrackers-local-backup" ||
    candidate.version !== 1 ||
    candidate.app !== "OWTrackers" ||
    !candidate.entries ||
    typeof candidate.entries !== "object" ||
    Array.isArray(candidate.entries)
  ) {
    throw new Error("Version ou structure de sauvegarde OWTrackers non reconnue.");
  }

  const entries = candidate.entries as Record<string, unknown>;
  const unknownKeys = Object.keys(entries).filter((key) => !isAllowedDataKey(key));
  if (unknownKeys.length > 0) {
    throw new Error(`Clés non autorisées dans la sauvegarde : ${unknownKeys.join(", ")}`);
  }

  return parsed as LocalMigrationBackupV1;
}

/**
 * Downloads a local backup. No data is uploaded to a server.
 */
export function downloadLocalMigrationBackup(): LocalMigrationBackupV1 {
  const backup = createLocalMigrationBackup();
  const blob = new Blob([JSON.stringify(backup, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `OWTrackers-sauvegarde-${backup.createdAt.slice(0, 10)}.json`;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return backup;
}
