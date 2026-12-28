/**
 * Opt-in Cloudflare read-only repository.
 * It implements the same contract as the local repository, but remains
 * disabled until the cutover is explicitly enabled and validated.
 */
import type { CloudflareBootstrapResponse } from "./cloudflareDataService";
import type { ReadRepository } from "./readRepository";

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
