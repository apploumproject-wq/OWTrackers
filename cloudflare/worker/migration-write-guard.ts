export interface MigrationGuardStatement {
  bind(...values: unknown[]): MigrationGuardStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface MigrationGuardDatabase {
  prepare(query: string): MigrationGuardStatement;
}

/**
 * Prevents administrative writes while an import is incomplete.
 * Both running and failed batches block writes because either state may
 * contain committed chunks that must be resumed or rolled back as a unit.
 */
export async function hasBlockingMigration(db: MigrationGuardDatabase): Promise<boolean> {
  const batch = await db.prepare(
    "SELECT id FROM migration_batches WHERE status IN ('running', 'failed') LIMIT 1",
  ).first<{ id: string }>();
  return batch !== null;
}
