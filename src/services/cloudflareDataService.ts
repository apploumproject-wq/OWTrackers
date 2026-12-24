/**
 * Read-only client for the Cloudflare business-data bootstrap.
 *
 * This transport is intentionally not wired into App.tsx. It does not read
 * from or write to localStorage and cannot mutate server-side business data.
 * The React app stays on its existing local data path until import,
 * reconciliation, and multi-device validation are complete.
 */

import type { CloudflareAuthUser } from "./cloudflareAuthService";

export interface CloudflareBootstrapResponse {
  schemaVersion: 1;
  actor: CloudflareAuthUser;
  permissions: string[];
  canAccessPlanning: boolean;
  users: CloudflareAuthUser[];
  data: Record<string, unknown[]>;
  counts: Record<string, number>;
}

type ApiErrorBody = { error?: unknown };

export class CloudflareDataError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "CloudflareDataError";
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(path: string): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const body = payload && typeof payload === "object"
      ? payload as ApiErrorBody
      : {};
    const code = typeof body.error === "string" ? body.error : "request_failed";
    const message = code === "authentication_required"
      ? "Session expirée. Veuillez vous reconnecter."
      : code === "bootstrap_too_large" || code === "bootstrap_response_too_large"
        ? "Les données sont trop volumineuses pour être chargées en une seule fois."
        : code;
    throw new CloudflareDataError(message, response.status, code);
  }

  return payload as T;
}

function isBootstrapResponse(value: unknown): value is CloudflareBootstrapResponse {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  if (result.schemaVersion !== 1 || !Array.isArray(result.permissions) ||
      typeof result.canAccessPlanning !== "boolean" ||
      !result.actor || typeof result.actor !== "object" ||
      !Array.isArray(result.users) ||
      !result.data || typeof result.data !== "object" || Array.isArray(result.data) ||
      !result.counts || typeof result.counts !== "object" || Array.isArray(result.counts)) return false;
  if (typeof (result.actor as Record<string, unknown>).id !== "string") return false;
  return Object.values(result.data as Record<string, unknown>).every(Array.isArray) &&
    Object.values(result.counts as Record<string, unknown>).every(
      (count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
    );
}

export const cloudflareDataService = {
  async getBootstrap(): Promise<CloudflareBootstrapResponse> {
    const result = await requestJson<unknown>("/data/bootstrap");
    if (!isBootstrapResponse(result)) {
      throw new CloudflareDataError("La réponse de synchronisation est invalide.", 502, "invalid_bootstrap_response");
    }
    return result;
  },
};
