/**
 * Opt-in Cloudflare read-only repository.
 * It implements the same contract as the local repository, but remains
 * disabled until the cutover is explicitly enabled and validated.
 */
import type { CloudflareBootstrapResponse } from "./cloudflareDataService";
import type { ReadRepository } from "./readRepository";
import { normalizeServerCollections } from "../domain/serverSnapshotNormalizer";
import type { LocalDataSnapshot } from "./localDataSnapshot";

export interface CloudflareBootstrapReader {
  getBootstrap(): Promise<CloudflareBootstrapResponse>;
}

export class CloudflareReadOnlyDisabledError extends Error {
  readonly code = "cloudflare_read_only_disabled";

  constructor() {
    super("La lecture Cloudflare est désactivée tant que le basculement n’a pas été validé.");
    this.name = "CloudflareReadOnlyDisabledError";
  }
}

export function createCloudflareReadOnlyRepository(
  reader: CloudflareBootstrapReader,
  enabled = false,
): ReadRepository<CloudflareBootstrapResponse> {
  return Object.freeze({
    source: "cloudflare" as const,
    isEnabled: () => enabled,
    async loadSnapshot(): Promise<CloudflareBootstrapResponse> {
      if (!enabled) throw new CloudflareReadOnlyDisabledError();
      return reader.getBootstrap();
    },
  });
}


const BOOTSTRAP_COLLECTIONS = [
  "admin_config", "schedules", "outing_requests", "companies", "tasks",
  "company_task_map", "teams", "reference_times", "objectives",
  "quality_criteria", "quality_records", "correction_requests",
  "legacy_audit_logs", "projects", "form_templates", "leaves",
  "planning_manual_rows", "planning_day_counts", "shift_states", "activities",
] as const;

export interface CloudflareDomainSnapshot {
  actor: CloudflareBootstrapResponse["actor"];
  permissions: string[];
  canAccessPlanning: boolean;
  users: CloudflareBootstrapResponse["users"];
  collections: LocalDataSnapshot;
  versions: Record<string, Record<string, string>>;
}

/**
 * Converts the provider-specific bootstrap envelope into the common
 * collection snapshot shape. The application remains read-only on this path.
 */
export function normalizeCloudflareBootstrapSnapshot(
  bootstrap: CloudflareBootstrapResponse,
): CloudflareDomainSnapshot {
  const collections = normalizeServerCollections(
    { data: bootstrap.data, counts: bootstrap.counts },
    BOOTSTRAP_COLLECTIONS,
  );
  return {
    actor: bootstrap.actor,
    permissions: [...bootstrap.permissions],
    canAccessPlanning: bootstrap.canAccessPlanning,
    users: bootstrap.users.map((user) => ({ ...user })),
    collections,
    versions: bootstrap.versions ? Object.fromEntries(
      Object.entries(bootstrap.versions).map(([collection, rows]) => [collection, { ...rows }]),
    ) : {},
  };
}

export function createCloudflareDomainReadOnlyRepository(
  reader: CloudflareBootstrapReader,
  enabled = false,
): ReadRepository<CloudflareDomainSnapshot> {
  return Object.freeze({
    source: "cloudflare" as const,
    isEnabled: () => enabled,
    async loadSnapshot(): Promise<CloudflareDomainSnapshot> {
      if (!enabled) throw new CloudflareReadOnlyDisabledError();
      return normalizeCloudflareBootstrapSnapshot(await reader.getBootstrap());
    },
  });
}
