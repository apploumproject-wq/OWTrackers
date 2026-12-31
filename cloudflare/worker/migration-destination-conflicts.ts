import type { MigrationImportPlan } from "./migration-import-plan";

export interface MigrationConflictStatement {
  bind(...values: unknown[]): MigrationConflictStatement;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
}

export interface MigrationConflictDatabase {
  prepare(query: string): MigrationConflictStatement;
}

export interface MigrationDestinationConflict {
  target: string;
  collection: string;
  recordId: string;
}

/**
 * Detects insert-only primary-key collisions before the first migration chunk
 * is accepted. Call this only after the migration write lock has been acquired,
 * so ordinary app writes cannot race the check.
 */
export async function findMigrationDestinationConflicts(
  db: MigrationConflictDatabase,
  plan: MigrationImportPlan,
): Promise<MigrationDestinationConflict[]> {
  const conflicts: MigrationDestinationConflict[] = [];
  for (const chunk of plan.chunks) {
    const ids = chunk.records.map((record) => record.recordId);
    if (!ids.length) continue;
    const placeholders = ids.map(() => "?").join(", ");
    let rows: Array<{ recordId: string }> = [];

    if (chunk.target === "app_records") {
      const result = await db.prepare(
        `SELECT record_id AS recordId FROM app_records WHERE collection = ? AND record_id IN (${placeholders})`,
      ).bind(chunk.collection, ...ids).all<{ recordId: string }>();
      rows = result.results ?? [];
    } else if (chunk.target === "users" && chunk.collection === "users") {
      const result = await db.prepare(
        `SELECT id AS recordId FROM users WHERE id IN (${placeholders})`,
      ).bind(...ids).all<{ recordId: string }>();
      rows = result.results ?? [];
    } else if (chunk.target === "supervisor_permissions" && chunk.collection === "supervisor_permissions") {
      const result = await db.prepare(
        `SELECT permission AS recordId FROM supervisor_permissions WHERE permission IN (${placeholders})`,
      ).bind(...ids).all<{ recordId: string }>();
      rows = result.results ?? [];
    } else if (chunk.target === "planning_access" && chunk.collection === "planning_access") {
      const result = await db.prepare(
        `SELECT user_id AS recordId FROM planning_access WHERE user_id IN (${placeholders})`,
      ).bind(...ids).all<{ recordId: string }>();
      rows = result.results ?? [];
    } else {
      throw new Error("UNSUPPORTED_MIGRATION_CONFLICT_TARGET");
    }

    for (const row of rows) {
      if (typeof row.recordId === "string" && row.recordId.trim()) {
        conflicts.push({ target: chunk.target, collection: chunk.collection, recordId: row.recordId });
      }
    }
  }
  return conflicts;
}
