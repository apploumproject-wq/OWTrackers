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
      !result.permissions.every((permission) => typeof permission === "string") ||
      typeof result.canAccessPlanning !== "boolean" ||
      !result.actor || typeof result.actor !== "object" || Array.isArray(result.actor) ||
      !Array.isArray(result.users) ||
      !result.users.every((user) => Boolean(user) && typeof user === "object" &&
        !Array.isArray(user) && typeof (user as Record<string, unknown>).id === "string") ||
      !result.data || typeof result.data !== "object" || Array.isArray(result.data) ||
      !result.counts || typeof result.counts !== "object" || Array.isArray(result.counts)) return false;
  if (typeof (result.actor as Record<string, unknown>).id !== "string" ||
      typeof (result.actor as Record<string, unknown>).fullName !== "string" ||
      !["admin", "manager", "supervisor", "employee"].includes(String((result.actor as Record<string, unknown>).role))) return false;
  const data = result.data as Record<string, unknown>;
  const counts = result.counts as Record<string, unknown>;
  if (!Object.values(data).every(Array.isArray) ||
      !Object.values(counts).every(
        (count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
      )) return false;
  const dataKeys = Object.keys(data).sort();
  const countKeys = Object.keys(counts).sort();
  return dataKeys.length === countKeys.length &&
    dataKeys.every((key, index) => key === countKeys[index] &&
      (counts[key] as number) === (data[key] as unknown[]).length);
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
