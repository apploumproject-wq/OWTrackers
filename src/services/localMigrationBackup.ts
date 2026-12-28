/**
 * Local OWTrackers backup for the Cloudflare migration.
 *
 * This exports business data only. It deliberately excludes the active
 * browser session and per-device theme preferences. Password hashes are
 * retained so existing accounts can be migrated without resetting passwords.
 * The resulting file is sensitive and must be stored securely.
 */

import { BASE_ROLE_PERMISSIONS, CONFIGURABLE_SUPERVISOR_PERMISSIONS } from "../core/permissions";
import {
  INITIAL_ADMIN_CONFIG,
  INITIAL_COMPANIES,
  INITIAL_COMPANY_TASK_MAP,
  INITIAL_FORM_TEMPLATES,
  INITIAL_QUALITY_CRITERIA,
  INITIAL_REFERENCE_TIMES,
  INITIAL_TASKS,
} from "../data/mockData";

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

const DEFAULT_BACKUP_VALUES: Record<string, unknown> = {
  owtrackers_admin_config_v1: INITIAL_ADMIN_CONFIG,
  owtrackers_schedules_v2: [],
  owtrackers_outing_requests_v2: [],
  owtrackers_companies_v1: INITIAL_COMPANIES,
  owtrackers_tasks_v1: INITIAL_TASKS,
  owtrackers_company_task_map_v1: INITIAL_COMPANY_TASK_MAP,
  owtrackers_accounts_v2: [],
  owtrackers_teams_v2: [],
  owtrackers_supervisor_perms_v1: BASE_ROLE_PERMISSIONS.supervisor.filter((permission) =>
    CONFIGURABLE_SUPERVISOR_PERMISSIONS.includes(permission)
  ),
  owtrackers_ref_times_v1: INITIAL_REFERENCE_TIMES,
  owtrackers_objectives_v2: [],
  owtrackers_qc_criteria_v1: INITIAL_QUALITY_CRITERIA,
  owtrackers_qc_records_v2: [],
  owtrackers_correction_requests_v2: [],
  owtrackers_audit_logs_v2: [],
  owtrackers_projects_v1: [],
  owtrackers_form_templates_v1: INITIAL_FORM_TEMPLATES,
  owtrackers_leaves_v1: [],
  owtrackers_planning_manual_rows_v1: [],
  owtrackers_planning_day_counts_v1: {},
  owtrackers_planning_access_users_v1: [],
};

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

function countRecords(key: string, value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (key === "owtrackers_admin_config_v1" || key.startsWith("owtrackers_shift_v2_")) return 1;
  if (key === "owtrackers_company_task_map_v1" || key === "owtrackers_planning_day_counts_v1") {
    return value && typeof value === "object" ? Object.keys(value).length : 1;
  }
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
    if (raw === null) {
      if (key in DEFAULT_BACKUP_VALUES) entries[key] = DEFAULT_BACKUP_VALUES[key];
      continue;
    }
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
    recordCount: Object.entries(entries).reduce<number>((total, [key, value]) => total + countRecords(key, value), 0),
    jsonBytes: new TextEncoder().encode(json).length,
  };

  return { ...backupBase, summary };
}

/**
 * Validates a backup file before a future import. Unknown keys are rejected
 * rather than silently accepted or written to browser storage.
 */
export function parseLocalMigrationBackup(raw: string): LocalMigrationBackupV1 {
  if (new TextEncoder().encode(raw).length > 50 * 1024 * 1024) {
    throw new Error("Fichier trop volumineux : la limite de validation est de 50 Mo.");
  }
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
  const missingKeys = STATIC_DATA_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(entries, key));
  if (missingKeys.length > 0) {
    throw new Error(`Sauvegarde incomplète : rubriques manquantes (${missingKeys.join(", ")}).`);
  }
  if (typeof candidate.createdAt !== "string" || Number.isNaN(Date.parse(candidate.createdAt))) {
    throw new Error("Date de création de la sauvegarde invalide.");
  }
  if (typeof candidate.sourceOrigin !== "string" || candidate.sourceOrigin.length > 500) {
    throw new Error("Origine de la sauvegarde invalide.");
  }
  if (!candidate.summary || typeof candidate.summary !== "object" || Array.isArray(candidate.summary)) {
    throw new Error("Résumé de sauvegarde absent ou invalide.");
  }
  const summary = candidate.summary as Record<string, unknown>;
  if (typeof summary.keyCount !== "number" || typeof summary.recordCount !== "number" || typeof summary.jsonBytes !== "number" ||
      summary.keyCount !== Object.keys(entries).length || summary.keyCount < 0 || summary.recordCount < 0 || summary.jsonBytes < 0) {
    throw new Error("Les compteurs du résumé ne correspondent pas au contenu de la sauvegarde.");
  }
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


export interface MigrationValidationIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  count?: number;
}

export interface LocalMigrationValidationReport {
  valid: boolean;
  keyCount: number;
  recordCount: number;
  accountCount: number;
  primaryAdminCount: number;
  issues: MigrationValidationIssue[];
}

const ARRAY_KEYS = [
  "owtrackers_schedules_v2", "owtrackers_outing_requests_v2",
  "owtrackers_companies_v1", "owtrackers_tasks_v1", "owtrackers_accounts_v2",
  "owtrackers_teams_v2", "owtrackers_ref_times_v1", "owtrackers_objectives_v2",
  "owtrackers_qc_criteria_v1", "owtrackers_qc_records_v2",
  "owtrackers_correction_requests_v2", "owtrackers_audit_logs_v2",
  "owtrackers_projects_v1", "owtrackers_form_templates_v1", "owtrackers_leaves_v1",
  "owtrackers_planning_manual_rows_v1",
] as const;

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function addIssue(
  issues: MigrationValidationIssue[],
  severity: MigrationValidationIssue["severity"],
  code: string,
  message: string,
  count?: number,
) {
  issues.push({ severity, code, message, ...(count === undefined ? {} : { count }) });
}

/**
 * Performs a read-only structural and referential preview. It never writes to
 * localStorage, D1, or the selected backup file.
 */
export function validateLocalMigrationBackup(
  backup: LocalMigrationBackupV1,
): LocalMigrationValidationReport {
  const issues: MigrationValidationIssue[] = [];
  const entries = backup.entries;
  if (!backup.createdAt || Number.isNaN(Date.parse(backup.createdAt))) {
    addIssue(issues, "error", "INVALID_CREATED_AT", "La date de création de la sauvegarde est invalide.");
  }
  if (!backup.sourceOrigin || backup.sourceOrigin.length > 500) {
    addIssue(issues, "warning", "INVALID_SOURCE_ORIGIN", "L'origine de la sauvegarde est absente ou inhabituelle.");
  }
  const accountValue = entries["owtrackers_accounts_v2"];
  const accounts = Array.isArray(accountValue) ? accountValue : [];
  const accountIds = new Set<string>();
  const teamValue = entries["owtrackers_teams_v2"];
  const teams = Array.isArray(teamValue) ? teamValue : [];
  const teamIds = new Set<string>();
  const companyValue = entries["owtrackers_companies_v1"];
  const companies = Array.isArray(companyValue) ? companyValue : [];
  const companyIds = new Set<string>();
  const taskValue = entries["owtrackers_tasks_v1"];
  const tasks = Array.isArray(taskValue) ? taskValue : [];
  const taskIds = new Set<string>();

  for (const key of ARRAY_KEYS) {
    if (entries[key] !== undefined && !Array.isArray(entries[key])) {
      addIssue(issues, "error", "INVALID_COLLECTION_TYPE", `La rubrique ${key} doit être une liste.`);
    }
  }

  for (const [key, value] of Object.entries(entries)) {
    if (key === "owtrackers_company_task_map_v1" || key === "owtrackers_planning_day_counts_v1" ||
        key === "owtrackers_admin_config_v1") {
      const objectValue = asObject(value);
      if (!objectValue) {
        addIssue(issues, "error", "INVALID_OBJECT_TYPE", `La rubrique ${key} doit être un objet.`);
      } else if (key === "owtrackers_admin_config_v1" &&
          typeof objectValue.lunchBreakMinutes !== "number") {
        addIssue(issues, "error", "INVALID_ADMIN_CONFIG", "La configuration globale ne contient pas une valeur numérique valide pour la pause déjeuner.");
      }
      continue;
    }
    if (key.startsWith("owtrackers_shift_v2_") && !asObject(value)) {
      addIssue(issues, "error", "INVALID_SHIFT", `L'état de présence ${key} doit être un objet.`);
    }
    if (key.startsWith("owtrackers_activities_v3_") && !Array.isArray(value)) {
      addIssue(issues, "error", "INVALID_ACTIVITIES", `Les activités ${key} doivent être une liste.`);
    }
  }

  const collectIds = (items: unknown[], label: string, target: Set<string>) => {
    const seen = new Set<string>();
    for (let index = 0; index < items.length; index += 1) {
      const row = asObject(items[index]);
      if (!row) {
        addIssue(issues, "error", "INVALID_RECORD", `${label} : l'enregistrement ${index + 1} n'est pas un objet.`);
        continue;
      }
      if (typeof row.id !== "string" || !row.id.trim()) {
        addIssue(issues, "error", "MISSING_ID", `${label} : identifiant manquant à l'enregistrement ${index + 1}.`);
        continue;
      }
      if (seen.has(row.id)) addIssue(issues, "error", "DUPLICATE_ID", `${label} contient un identifiant en double : ${row.id}.`);
      seen.add(row.id);
      target.add(row.id);
    }
  };

  collectIds(accounts, "Comptes", accountIds);
  collectIds(teams, "Équipes", teamIds);
  collectIds(companies, "Sociétés", companyIds);
  collectIds(tasks, "Tâches", taskIds);

  // Schedule records are keyed by userId in localStorage and deliberately do
  // not carry an id field. Keep validation aligned with the import planner,
  // which uses userId as the stable D1 record ID.
  const schedules = entries["owtrackers_schedules_v2"];
  if (Array.isArray(schedules)) {
    const seenScheduleUsers = new Set<string>();
    for (let index = 0; index < schedules.length; index += 1) {
      const row = asObject(schedules[index]);
      if (!row) {
        addIssue(issues, "error", "INVALID_RECORD", `Horaires : l'enregistrement ${index + 1} n'est pas un objet.`);
        continue;
      }
      if (typeof row.userId !== "string" || !row.userId.trim()) {
        addIssue(issues, "error", "SCHEDULE_USER_ID_REQUIRED", `Horaires : identifiant utilisateur manquant à l'enregistrement ${index + 1}.`);
        continue;
      }
      if (seenScheduleUsers.has(row.userId)) {
        addIssue(issues, "error", "DUPLICATE_SCHEDULE_USER", `Plusieurs horaires sont associés au même compte : ${row.userId}.`);
      }
      seenScheduleUsers.add(row.userId);
    }
  }

  for (const key of ARRAY_KEYS) {
    if (["owtrackers_accounts_v2", "owtrackers_teams_v2", "owtrackers_companies_v1", "owtrackers_tasks_v1", "owtrackers_schedules_v2"].includes(key)) continue;
    const items = entries[key];
    if (!Array.isArray(items)) continue;
    collectIds(items, key, new Set<string>());
  }

  const primaryAdmins = accounts.filter((item) => asObject(item)?.isPrimaryAdmin === true);
  if (accounts.length === 0) addIssue(issues, "error", "NO_ACCOUNTS", "Aucun compte utilisateur n'est présent dans la sauvegarde.");
  if (primaryAdmins.length !== 1) {
    addIssue(issues, "error", "PRIMARY_ADMIN_COUNT", `Un seul administrateur principal est attendu ; ${primaryAdmins.length} trouvé(s).`);
  }

  for (const item of accounts) {
    const row = asObject(item);
    if (!row) continue;
    if (typeof row.passwordHash !== "string" || !row.passwordHash.includes("$")) {
      addIssue(issues, "warning", "PASSWORD_HASH_MISSING", `Le compte ${String(row.id ?? "sans ID")} ne semble pas contenir un ancien hash de mot de passe exploitable.`);
    }
    if (typeof row.teamId === "string" && row.teamId && teams.length > 0 && !teamIds.has(row.teamId)) {
      addIssue(issues, "warning", "UNKNOWN_TEAM", `Le compte ${String(row.id)} référence une équipe absente : ${row.teamId}.`);
    }
  }

  for (const item of teams) {
    const row = asObject(item);
    if (row && typeof row.supervisorId === "string" && row.supervisorId && accounts.length > 0 && !accountIds.has(row.supervisorId)) {
      addIssue(issues, "warning", "UNKNOWN_SUPERVISOR", `L'équipe ${String(row.id)} référence un superviseur absent : ${row.supervisorId}.`);
    }
  }

  const referenceTimes = entries["owtrackers_ref_times_v1"];
  if (Array.isArray(referenceTimes)) {
    for (const item of referenceTimes) {
      const row = asObject(item);
      if (!row) continue;
      if (typeof row.companyId === "string" && companies.length > 0 && !companyIds.has(row.companyId)) {
        addIssue(issues, "warning", "UNKNOWN_COMPANY", `Un temps de référence référence une société absente : ${row.companyId}.`);
      }
      if (typeof row.taskId === "string" && tasks.length > 0 && !taskIds.has(row.taskId)) {
        addIssue(issues, "warning", "UNKNOWN_TASK", `Un temps de référence référence une tâche absente : ${row.taskId}.`);
      }
    }
  }

  const taskMap = asObject(entries["owtrackers_company_task_map_v1"]);
  if (taskMap) {
    for (const [companyId, taskList] of Object.entries(taskMap)) {
      if (companies.length > 0 && !companyIds.has(companyId)) {
        addIssue(issues, "warning", "TASK_MAP_UNKNOWN_COMPANY", `La configuration société/tâches référence une société absente : ${companyId}.`);
      }
      if (!Array.isArray(taskList)) {
        addIssue(issues, "error", "INVALID_TASK_MAP", `La liste des tâches de la société ${companyId} est invalide.`);
        continue;
      }
      for (const taskId of taskList) {
        if (typeof taskId !== "string" || (tasks.length > 0 && !taskIds.has(taskId))) {
          addIssue(issues, "warning", "TASK_MAP_UNKNOWN_TASK", `La société ${companyId} référence une tâche absente : ${String(taskId)}.`);
        }
      }
    }
  }

  for (const prefix of DATA_KEY_PREFIXES) {
    for (const [key, value] of Object.entries(entries)) {
      if (!key.startsWith(prefix)) continue;
      const ownerId = key.slice(prefix.length);
      if (!accountIds.has(ownerId)) {
        addIssue(issues, "warning", "UNKNOWN_DATA_OWNER", `Les données ${key} ne correspondent à aucun compte sauvegardé.`);
      }
      if (prefix === "owtrackers_activities_v3_" && Array.isArray(value)) {
        for (const activity of value) {
          const row = asObject(activity);
          if (row && typeof row.userId === "string" && row.userId !== ownerId) {
            addIssue(issues, "error", "ACTIVITY_OWNER_MISMATCH", `Une activité de ${key} appartient à un autre utilisateur (${row.userId}).`);
          }
        }
      }
    }
  }

  const recordCount = Object.entries(entries).reduce<number>((total, [key, value]) => total + countRecords(key, value), 0);
  return {
    valid: !issues.some((issue) => issue.severity === "error"),
    keyCount: Object.keys(entries).length,
    recordCount,
    accountCount: accounts.length,
    primaryAdminCount: primaryAdmins.length,
    issues,
  };
}
