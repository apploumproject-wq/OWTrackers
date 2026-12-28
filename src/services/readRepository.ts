/**
 * Shared contract for read-only data sources during the migration period.
 * The generic snapshot type keeps the legacy and Cloudflare wire formats
 * distinct until an explicit, tested domain normalizer maps them together.
 */
export interface ReadRepository<TSnapshot> {
  readonly source: "local" | "cloudflare";
  isEnabled(): boolean;
  loadSnapshot(): Promise<TSnapshot>;
}

export interface SnapshotReader<TSnapshot> {
  loadSnapshot(): Promise<TSnapshot>;
}

export function createReadRepository<TSnapshot>(
  source: ReadRepository<TSnapshot>["source"],
  reader: SnapshotReader<TSnapshot>,
  enabled = true,
): ReadRepository<TSnapshot> {
  return Object.freeze({
    source,
    isEnabled: () => enabled,
    async loadSnapshot(): Promise<TSnapshot> {
      if (!enabled) {
        throw new Error(`Lecture ${source} désactivée.`);
      }
      return reader.loadSnapshot();
    },
  });
}
