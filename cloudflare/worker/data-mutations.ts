export type GlobalDataCollection =
  | "companies"
  | "tasks"
  | "company_task_map"
  | "teams"
  | "reference_times"
  | "objectives"
  | "quality_criteria"
  | "form_templates"
  | "projects"
  | "admin_config";

export type DataMutationOperation = "create" | "update" | "delete";

export interface DataMutationRequest {
  operation: DataMutationOperation;
  collection: GlobalDataCollection;
  recordId: string;
  payload?: Record<string, unknown>;
  expectedUpdatedAt?: string;
}

export interface DataMutationActor {
  id: string;
  role: "admin" | "manager" | "supervisor" | "employee";
}

export interface ExistingDataMutationRecord {
  payload: string;
  updated_at: string;
  owner_user_id: string | null;
}

export interface DataMutationStatement {
  bind(...values: unknown[]): DataMutationStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface DataMutationDatabase {
  prepare(query: string): DataMutationStatement;
}

export interface DataMutationResult {
  operation: DataMutationOperation;
  collection: GlobalDataCollection;
  recordId: string;
  updatedAt: string | null;
}

const GLOBAL_COLLECTIONS = new Set<GlobalDataCollection>([
  "companies", "tasks", "company_task_map", "teams", "reference_times",
  "objectives", "quality_criteria", "form_templates", "projects", "admin_config",
]);

function requiredText(value: unknown, code: string, maxLength = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new Error(code);
  }
  return value.trim();
}

function validIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function nextUpdatedAt(now: string, previous: string): string {
  const nowMs = Date.parse(now);
  const previousMs = Date.parse(previous);
  if (!Number.isFinite(nowMs)) throw new Error("INVALID_MUTATION_TIMESTAMP");
  return new Date(Math.max(nowMs, Number.isFinite(previousMs) ? previousMs + 1 : nowMs)).toISOString();
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isText(value: unknown, max = 256): value is string {
  return typeof value === "string" && Boolean(value.trim()) && value.length <= max;
}

function validStringArray(value: unknown, maxItems = 500): value is string[] {
  return Array.isArray(value) && value.length <= maxItems &&
    value.every((item) => isText(item, 256)) &&
    new Set(value).size === value.length;
}

const FORM_FIELD_TYPES = new Set(["short_text", "long_text", "number", "email", "date", "time", "select", "radio", "checkbox"]);

function validFormFields(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 100) return false;
  const ids = new Set<string>();
  return value.every((item) => {
    if (!isObject(item) || !isText(item.id, 128) || ids.has(item.id) ||
        !isText(item.label, 200) || !FORM_FIELD_TYPES.has(String(item.type)) ||
        typeof item.required !== "boolean" || typeof item.active !== "boolean" ||
        !Number.isSafeInteger(item.order) || (item.order as number) < 0 ||
        (item.options !== undefined && !validStringArray(item.options, 100))) return false;
    ids.add(item.id);
    return true;
  });
}

function validProjectCatalog(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 500) return false;
  const ids = new Set<string>();
  return value.every((item) => {
    if (!isObject(item) || !isText(item.id, 128) || ids.has(item.id) ||
        !isText(item.name, 200)) return false;
    ids.add(item.id);
    return (item.createdAt === undefined || validIsoTimestamp(item.createdAt)) &&
      (item.updatedAt === undefined || validIsoTimestamp(item.updatedAt));
  });
}

function validateCollectionPayload(
  collection: GlobalDataCollection,
  recordId: string,
  payload: Record<string, unknown>,
): void {
  const valid = (() => {
    switch (collection) {
      case "companies":
      case "tasks":
        return isText(payload.name, 200) &&
          typeof payload.archived === "boolean" && validIsoTimestamp(payload.createdAt);
      case "company_task_map":
        return validStringArray(payload.taskIds, 500);
      case "teams":
        return isText(payload.name, 200) && typeof payload.site === "string" &&
          typeof payload.supervisorId === "string" && typeof payload.supervisorName === "string" &&
          typeof payload.defaultCompanyId === "string" &&
          typeof payload.productivityRate === "number" && Number.isFinite(payload.productivityRate) &&
          payload.productivityRate >= 0 && payload.productivityRate <= 1000 &&
          typeof payload.qualityScore === "number" && Number.isFinite(payload.qualityScore) &&
          payload.qualityScore >= 0 && payload.qualityScore <= 100;
      case "reference_times":
        return isText(payload.companyId, 128) && isText(payload.taskId, 128) &&
          Number.isSafeInteger(payload.referenceMinutes) &&
          (payload.referenceMinutes as number) >= 1 && (payload.referenceMinutes as number) <= 1440;
      case "objectives":
        return ["employee", "team"].includes(String(payload.scopeType)) &&
          isText(payload.scopeId, 128) && isText(payload.companyId, 128) &&
          isText(payload.taskId, 128) && ["jour", "semaine", "mois"].includes(String(payload.period)) &&
          Number.isSafeInteger(payload.targetDossiers) &&
          (payload.targetDossiers as number) >= 0 && (payload.targetDossiers as number) <= 1000000;
      case "quality_criteria":
        return isText(payload.label, 200) && typeof payload.active === "boolean";
      case "admin_config":
        return recordId === "__global__" &&
          ["lunchBreakMinutes", "morningBreakMinutes", "afternoonBreakMinutes"].every((key) =>
            Number.isSafeInteger(payload[key]) && (payload[key] as number) >= 15 && (payload[key] as number) <= 120) &&
          Number.isSafeInteger(payload.lateToleranceMinutes) &&
          (payload.lateToleranceMinutes as number) >= 0 && (payload.lateToleranceMinutes as number) <= 30;
      case "form_templates":
        return isText(payload.name, 200) && typeof payload.description === "string" &&
          typeof payload.isPredefined === "boolean" && validFormFields(payload.fields) &&
          validIsoTimestamp(payload.createdAt) && validIsoTimestamp(payload.updatedAt) &&
          isText(payload.createdByName, 200);
      case "projects": {
        if (!isText(payload.name, 200) || !isText(payload.code, 80) ||
            typeof payload.description !== "string" || typeof payload.active !== "boolean" ||
            !validStringArray(payload.assignedTeamIds) || !validStringArray(payload.addedEmployeeIds) ||
            !validStringArray(payload.excludedEmployeeIds) ||
            !isText(payload.currentFormVersionId, 128) ||
            !Number.isSafeInteger(payload.currentFormVersionNumber) ||
            (payload.currentFormVersionNumber as number) < 1 ||
            !Array.isArray(payload.formVersions) || payload.formVersions.length > 200 ||
            !validIsoTimestamp(payload.createdAt) || !validIsoTimestamp(payload.updatedAt) ||
            !isText(payload.createdByName, 200) ||
            (payload.companies !== undefined && !validProjectCatalog(payload.companies)) ||
            (payload.tasks !== undefined && !validProjectCatalog(payload.tasks))) return false;
        const versionIds = new Set<string>();
        const versionsValid = payload.formVersions.every((version) => {
          if (!isObject(version) || !isText(version.id, 128) || versionIds.has(version.id) ||
              version.projectId !== recordId || !Number.isSafeInteger(version.versionNumber) ||
              (version.versionNumber as number) < 1 || !validFormFields(version.fields) ||
              !validIsoTimestamp(version.publishedAt) ||
              !isText(version.publishedById, 128) || !isText(version.publishedByName, 200)) return false;
          versionIds.add(version.id);
          return true;
        });
        return versionsValid && payload.formVersions.some((version) =>
          isObject(version) && version.id === payload.currentFormVersionId &&
          version.versionNumber === payload.currentFormVersionNumber);
      }
      default:
        return false;
    }
  })();
  if (!valid) throw new Error("INVALID_COLLECTION_PAYLOAD");
}

interface MutationSqlGuard {
  sql: string;
  values: unknown[];
}

function buildReferenceGuard(collection: GlobalDataCollection, recordId: string, payload: Record<string, unknown>): MutationSqlGuard {
  switch (collection) {
    case "company_task_map":
      return {
        sql: `AND EXISTS (
          SELECT 1 FROM app_records c
          WHERE c.collection = 'companies' AND c.record_id = ? AND c.owner_user_id IS NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM json_each(?) requested
          WHERE NOT EXISTS (
            SELECT 1 FROM app_records t
            WHERE t.collection = 'tasks' AND t.record_id = requested.value AND t.owner_user_id IS NULL
          )
        )`,
        values: [recordId, JSON.stringify(payload.taskIds)],
      };
    case "teams":
      return {
        sql: `AND (? = '' OR EXISTS (SELECT 1 FROM users u WHERE u.id = ?))
          AND (? = '' OR EXISTS (
            SELECT 1 FROM app_records c WHERE c.collection = 'companies' AND c.record_id = ? AND c.owner_user_id IS NULL
          ))`,
        values: [payload.supervisorId, payload.supervisorId, payload.defaultCompanyId, payload.defaultCompanyId],
      };
    case "reference_times":
      return {
        sql: `AND EXISTS (
          SELECT 1 FROM app_records c WHERE c.collection = 'companies' AND c.record_id = ? AND c.owner_user_id IS NULL
        )
        AND EXISTS (
          SELECT 1 FROM app_records t WHERE t.collection = 'tasks' AND t.record_id = ? AND t.owner_user_id IS NULL
        )`,
        values: [payload.companyId, payload.taskId],
      };
    case "objectives":
      return {
        sql: `AND (
          (? = 'employee' AND EXISTS (SELECT 1 FROM users u WHERE u.id = ?))
          OR (? = 'team' AND EXISTS (
            SELECT 1 FROM app_records t WHERE t.collection = 'teams' AND t.record_id = ? AND t.owner_user_id IS NULL
          ))
        )
        AND (? = 'all' OR EXISTS (
          SELECT 1 FROM app_records c WHERE c.collection = 'companies' AND c.record_id = ? AND c.owner_user_id IS NULL
        ))
        AND (? = 'all' OR EXISTS (
          SELECT 1 FROM app_records t WHERE t.collection = 'tasks' AND t.record_id = ? AND t.owner_user_id IS NULL
        ))`,
        values: [
          payload.scopeType, payload.scopeId, payload.scopeType, payload.scopeId,
          payload.companyId, payload.companyId, payload.taskId, payload.taskId,
        ],
      };
    case "projects":
      return {
        sql: `AND NOT EXISTS (
          SELECT 1 FROM json_each(?) requested
          WHERE NOT EXISTS (SELECT 1 FROM app_records t WHERE t.collection = 'teams' AND t.record_id = requested.value AND t.owner_user_id IS NULL)
        )
        AND NOT EXISTS (
          SELECT 1 FROM json_each(?) requested
          WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = requested.value)
        )
        AND NOT EXISTS (
          SELECT 1 FROM json_each(?) requested
          WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = requested.value)
        )
        AND NOT EXISTS (
          SELECT 1 FROM json_each(?) versions
          WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = json_extract(versions.value, '$.publishedById'))
        )`,
        values: [
          JSON.stringify(payload.assignedTeamIds),
          JSON.stringify(payload.addedEmployeeIds),
          JSON.stringify(payload.excludedEmployeeIds),
          JSON.stringify(payload.formVersions),
        ],
      };
    default:
      return { sql: "", values: [] };
  }
}

function buildDeleteReferenceGuard(collection: GlobalDataCollection, recordId: string): MutationSqlGuard {
  if (collection === "companies") {
    return {
      sql: `AND NOT EXISTS (
        SELECT 1 FROM app_records r
        WHERE (r.collection = 'company_task_map' AND r.record_id = ?)
          OR (r.collection = 'reference_times' AND json_extract(r.payload, '$.companyId') = ?)
          OR (r.collection = 'objectives' AND json_extract(r.payload, '$.companyId') = ?)
          OR (r.collection = 'teams' AND json_extract(r.payload, '$.defaultCompanyId') = ?)
      )`,
      values: [recordId, recordId, recordId, recordId],
    };
  }
  if (collection === "tasks") {
    return {
      sql: `AND NOT EXISTS (
        SELECT 1 FROM app_records r
        WHERE (r.collection = 'reference_times' AND json_extract(r.payload, '$.taskId') = ?)
          OR (r.collection = 'objectives' AND json_extract(r.payload, '$.taskId') = ?)
          OR (r.collection = 'company_task_map' AND EXISTS (
            SELECT 1 FROM json_each(r.payload, '$.taskIds') task WHERE task.value = ?
          ))
      )`,
      values: [recordId, recordId, recordId],
    };
  }
  if (collection === "teams") {
    return {
      sql: `AND NOT EXISTS (
        SELECT 1 FROM app_records r
        WHERE (r.collection = 'objectives' AND json_extract(r.payload, '$.scopeType') = 'team' AND json_extract(r.payload, '$.scopeId') = ?)
          OR (r.collection = 'projects' AND EXISTS (
            SELECT 1 FROM json_each(r.payload, '$.assignedTeamIds') team WHERE team.value = ?
          ))
          OR (r.collection = 'schedules' AND json_extract(r.payload, '$.teamId') = ?)
          OR EXISTS (SELECT 1 FROM users u WHERE json_extract(u.profile_json, '$.teamId') = ?)
      )`,
      values: [recordId, recordId, recordId, recordId],
    };
  }
  return { sql: "", values: [] };
}

function assertPayload(
  collection: GlobalDataCollection,
  recordId: string,
  value: unknown,
): Record<string, unknown> {
  if (!isObject(value)) throw new Error("INVALID_MUTATION_PAYLOAD");
  const payload = value;
  if (payload.id !== recordId) throw new Error("INVALID_MUTATION_RECORD_ID");
  if (collection === "admin_config" && recordId !== "__global__") {
    throw new Error("INVALID_ADMIN_CONFIG_ID");
  }
  validateCollectionPayload(collection, recordId, payload);
  return payload;
}

/**
 * Builds an atomic, optimistic-concurrency-protected mutation batch for global
 * reference/configuration collections. User-owned and workflow collections
 * deliberately require their own narrower policies and are not accepted here.
 *
 * Each mutation is followed by a changes() assertion. If a conditional
 * INSERT/UPDATE/DELETE affects zero rows (for example because a migration lock
 * appeared or a version changed after preflight), the assertion deliberately
 * duplicates the immutable primary-admin user key and aborts the entire D1 batch.
 */
export function buildGlobalDataMutationStatements(
  db: DataMutationDatabase,
  actor: DataMutationActor,
  operations: readonly DataMutationRequest[],
  existingRecords: ReadonlyMap<string, ExistingDataMutationRecord | null>,
  now: string,
  auditIds: readonly string[],
): { statements: DataMutationStatement[]; results: DataMutationResult[] } {
  if (actor.role !== "admin" && actor.role !== "manager") {
    throw new Error("FORBIDDEN_DATA_MUTATION");
  }
  if (!validIsoTimestamp(now)) throw new Error("INVALID_MUTATION_TIMESTAMP");
  if (!operations.length || operations.length > 25 || auditIds.length !== operations.length) {
    throw new Error("INVALID_MUTATION_BATCH_SIZE");
  }

  const seen = new Set<string>();
  const statements: DataMutationStatement[] = [];
  const results: DataMutationResult[] = [];

  const assertionSql = `
    INSERT INTO users (
      id, username, username_normalized, matricule, matricule_normalized,
      email, email_normalized, full_name, role, account_status, is_primary_admin,
      password_hash, profile_json, created_at, updated_at
    )
    SELECT
      id, username, username_normalized, matricule, matricule_normalized,
      email, email_normalized, full_name, role, account_status, is_primary_admin,
      password_hash, profile_json, created_at, updated_at
    FROM users
    WHERE is_primary_admin = 1 AND changes() = 0
    LIMIT 1
  `;

  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index];
    if (!GLOBAL_COLLECTIONS.has(operation.collection)) throw new Error("UNSUPPORTED_DATA_COLLECTION");
    const collection = operation.collection;
    const recordId = requiredText(operation.recordId, "INVALID_MUTATION_RECORD_ID");
    const identity = collection + ":" + recordId;
    if (seen.has(identity)) throw new Error("DUPLICATE_MUTATION_TARGET");
    seen.add(identity);

    if (collection === "admin_config" && actor.role !== "admin") {
      throw new Error("FORBIDDEN_ADMIN_CONFIG_MUTATION");
    }

    const existing = existingRecords.get(identity) ?? null;
    const auditId = requiredText(auditIds[index], "INVALID_AUDIT_ID");
    let beforeJson: string | null = null;
    let afterJson: string | null = null;
    let updatedAt: string | null = now;

    if (operation.operation === "create") {
      const payload = assertPayload(collection, recordId, operation.payload);
      if (existing) throw new Error("DATA_RECORD_ALREADY_EXISTS");
      afterJson = JSON.stringify(payload);
      const referenceGuard = buildReferenceGuard(collection, recordId, payload);
      statements.push(db.prepare(
        "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT ?, ?, NULL, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed')) " + referenceGuard.sql
      ).bind(collection, recordId, afterJson, now, now, actor.id, ...referenceGuard.values));
    } else if (operation.operation === "update") {
      const payload = assertPayload(collection, recordId, operation.payload);
      if (!existing) throw new Error("DATA_RECORD_NOT_FOUND");
      if (existing.owner_user_id !== null) throw new Error("DATA_RECORD_OWNER_MISMATCH");
      if (!validIsoTimestamp(operation.expectedUpdatedAt) ||
          operation.expectedUpdatedAt !== existing.updated_at) {
        throw new Error("DATA_RECORD_VERSION_CONFLICT");
      }
      beforeJson = existing.payload;
      afterJson = JSON.stringify(payload);
      updatedAt = nextUpdatedAt(now, existing.updated_at);
      const referenceGuard = buildReferenceGuard(collection, recordId, payload);
      statements.push(db.prepare(
        "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = ? AND record_id = ? AND owner_user_id IS NULL AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed')) " + referenceGuard.sql
      ).bind(afterJson, updatedAt, actor.id, collection, recordId, operation.expectedUpdatedAt, ...referenceGuard.values));
    } else if (operation.operation === "delete") {
      if (operation.payload !== undefined) throw new Error("DELETE_PAYLOAD_NOT_ALLOWED");
      if (!existing) throw new Error("DATA_RECORD_NOT_FOUND");
      if (existing.owner_user_id !== null) throw new Error("DATA_RECORD_OWNER_MISMATCH");
      if (!validIsoTimestamp(operation.expectedUpdatedAt) ||
          operation.expectedUpdatedAt !== existing.updated_at) {
        throw new Error("DATA_RECORD_VERSION_CONFLICT");
      }
      beforeJson = existing.payload;
      updatedAt = null;
      const referenceGuard = buildDeleteReferenceGuard(collection, recordId);
      statements.push(db.prepare(
        "DELETE FROM app_records WHERE collection = ? AND record_id = ? AND owner_user_id IS NULL AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed')) " + referenceGuard.sql
      ).bind(collection, recordId, operation.expectedUpdatedAt, ...referenceGuard.values));
    } else {
      throw new Error("INVALID_MUTATION_OPERATION");
    }

    // Fail the entire transaction if the preceding conditional mutation did
    // not affect exactly one row. The duplicate primary-admin key is intentional.
    statements.push(db.prepare(assertionSql).bind());
    statements.push(db.prepare(
      "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      auditId,
      actor.id,
      "data." + operation.operation,
      collection,
      recordId,
      beforeJson,
      afterJson,
      "Cloudflare data mutation",
      now,
    ));
    results.push({ operation: operation.operation, collection, recordId, updatedAt });
  }

  return { statements, results };
}
