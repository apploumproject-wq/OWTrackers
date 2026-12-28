/**
 * Read-only repository boundary for the first Cloudflare cutover phase.
 *
 * It is deliberately opt-in and exposes no mutation methods. The application
 * continues using storageService until the normalized read model is verified.
 */
import type { CloudflareBootstrapResponse } from "./cloudflareDataService";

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
) {
  return Object.freeze({
    isEnabled(): boolean {
      return enabled;
    },

    async loadSnapshot(): Promise<CloudflareBootstrapResponse> {
      if (!enabled) throw new CloudflareReadOnlyDisabledError();
      return reader.getBootstrap();
    },
  });
}
