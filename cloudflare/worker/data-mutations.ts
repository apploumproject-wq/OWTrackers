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

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" ||
      !/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function requiredText(value: unknown, max = 256): value is string {
  return typeof value === "string" && Boolean(value.trim()) && value.length <= max;
}

function validStringArray(value: unknown, maxItems = 500): value is string[] {
  return Array.isArray(value) && value.length <= maxItems &&
    value.every((item) => requiredText(item, 256)) &&
    new Set(value).size === value.length;
}

const FORM_FIELD_TYPES = new Set(["text", "textarea", "number", "email", "date", "time", "select", "radio", "checkbox"]);

function validFormFields(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 100) return false;
  const ids = new Set<string>();
  return value.every((item) => {
    if (!isObject(item) || !requiredText(item.id, 128) || ids.has(item.id) ||
        !requiredText(item.label, 200) || !FORM_FIELD_TYPES.has(String(item.type)) ||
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
    if (!isObject(item) || !requiredText(item.id, 128) || ids.has(item.id) ||
        !requiredText(item.name, 200)) return false;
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
        return requiredText(payload.name, 200) &&
          typeof payload.archived === "boolean" && validIsoTimestamp(payload.createdAt);
      case "company_task_map":
        return validStringArray(payload.taskIds, 500);
      case "teams":
        return requiredText(payload.name, 200) && typeof payload.site === "string" &&
          typeof payload.supervisorId === "string" && typeof payload.supervisorName === "string" &&
          typeof payload.defaultCompanyId === "string" &&
          typeof payload.productivityRate === "number" && Number.isFinite(payload.productivityRate) &&
          payload.productivityRate >= 0 && payload.productivityRate <= 1000 &&
          typeof payload.qualityScore === "number" && Number.isFinite(payload.qualityScore) &&
          payload.qualityScore >= 0 && payload.qualityScore <= 100;
      case "reference_times":
        return requiredText(payload.companyId, 128) && requiredText(payload.taskId, 128) &&
          Number.isSafeInteger(payload.referenceMinutes) &&
          (payload.referenceMinutes as number) >= 1 && (payload.referenceMinutes as number) <= 1440;
      case "objectives":
        return ["employee", "team"].includes(String(payload.scopeType)) &&
          requiredText(payload.scopeId, 128) && requiredText(payload.companyId, 128) &&
          requiredText(payload.taskId, 128) && ["jour", "semaine", "mois"].includes(String(payload.period)) &&
          Number.isSafeInteger(payload.targetDossiers) &&
          (payload.targetDossiers as number) >= 0 && (payload.targetDossiers as number) <= 1000000;
      case "quality_criteria":
        return requiredText(payload.label, 200) && typeof payload.active === "boolean";
      case "admin_config":
        return recordId === "__global__" &&
          ["lunchBreakMinutes", "morningBreakMinutes", "afternoonBreakMinutes"].every((key) =>
            Number.isSafeInteger(payload[key]) && (payload[key] as number) >= 15 && (payload[key] as number) <= 120) &&
          Number.isSafeInteger(payload.lateToleranceMinutes) &&
          (payload.lateToleranceMinutes as number) >= 0 && (payload.lateToleranceMinutes as number) <= 30;
      case "form_templates":
        return requiredText(payload.name, 200) && typeof payload.description === "string" &&
          typeof payload.isPredefined === "boolean" && validFormFields(payload.fields) &&
          validIsoTimestamp(payload.createdAt) && validIsoTimestamp(payload.updatedAt) &&
          requiredText(payload.createdByName, 200);
      case "projects": {
        if (!requiredText(payload.name, 200) || !requiredText(payload.code, 80) ||
            typeof payload.description !== "string" || typeof payload.active !== "boolean" ||
            !validStringArray(payload.assignedTeamIds) || !validStringArray(payload.addedEmployeeIds) ||
            !validStringArray(payload.excludedEmployeeIds) ||
            !requiredText(payload.currentFormVersionId, 128) ||
            !Number.isSafeInteger(payload.currentFormVersionNumber) ||
            (payload.currentFormVersionNumber as number) < 1 ||
            !Array.isArray(payload.formVersions) || payload.formVersions.length > 200 ||
            !validIsoTimestamp(payload.createdAt) || !validIsoTimestamp(payload.updatedAt) ||
            !requiredText(payload.createdByName, 200) ||
            (payload.companies !== undefined && !validProjectCatalog(payload.companies)) ||
            (payload.tasks !== undefined && !validProjectCatalog(payload.tasks))) return false;
        const versionIds = new Set<string>();
        return payload.formVersions.every((version) => {
          if (!isObject(version) || !requiredText(version.id, 128) || versionIds.has(version.id) ||
              version.projectId !== recordId || !Number.isSafeInteger(version.versionNumber) ||
              (version.versionNumber as number) < 1 || !validFormFields(version.fields) ||
              !validIsoTimestamp(version.publishedAt) ||
              !requiredText(version.publishedById, 128) || !requiredText(version.publishedByName, 200)) return false;
          versionIds.add(version.id);
          return true;
        });
      }
      default:
        return false;
    }
  })();
  if (!valid) throw new Error("INVALID_COLLECTION_PAYLOAD");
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
      statements.push(db.prepare(
        "INSERT INTO app_records (collection, record_id, owner_user_id, payload, created_at, updated_at, updated_by) SELECT ?, ?, NULL, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
      ).bind(collection, recordId, afterJson, now, now, actor.id));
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
      statements.push(db.prepare(
        "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = ? AND record_id = ? AND owner_user_id IS NULL AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
      ).bind(afterJson, now, actor.id, collection, recordId, operation.expectedUpdatedAt));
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
      statements.push(db.prepare(
        "DELETE FROM app_records WHERE collection = ? AND record_id = ? AND owner_user_id IS NULL AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
      ).bind(collection, recordId, operation.expectedUpdatedAt));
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
