/**
 * Explicit, read-only server preview for a local OWTrackers backup.
 *
 * Calling this function uploads the selected backup to the authenticated
 * Cloudflare Worker for validation and account reconciliation. It never
 * imports data. It is intentionally not invoked automatically or wired into
 * the React screens yet.
 */

import type { LocalMigrationBackupV1 } from "./localMigrationBackup";

export interface CloudflareMigrationPreview {
  previewOnly: true;
  writesPerformed: false;
  digest: string;
  keyCount: number;
  recordCount: number;
  accountCount: number;
  primaryAdminCount: number;
  errors: string[];
  valid: boolean;
  readyForImport: boolean;
  accountReconciliation: {
    safeToPrepare: boolean;
    requiresPrimaryAdminConfirmation: boolean;
    sourceAccountCount: number;
    destinationAccountCount: number;
    primaryAdminTargetId?: string;
    items: Array<{
      sourceUserId: string;
      targetUserId?: string;
      status: "primary_admin_confirmation_required" | "match_existing" | "create_new" | "conflict";
      reason: string;
      passwordStrategy: "preserve_destination" | "import_legacy_hash" | "reset_required";
    }>;
    errors: string[];
    warnings: string[];
  };
  warnings: string[];
}

export class CloudflareMigrationPreviewError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "CloudflareMigrationPreviewError";
    this.status = status;
    this.code = code;
  }
}

function isPreviewResponse(value: unknown): value is CloudflareMigrationPreview {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  const reconciliation = result.accountReconciliation;
  if (result.previewOnly !== true || result.writesPerformed !== false ||
      typeof result.digest !== "string" || !/^[a-f0-9]{64}$/.test(result.digest) ||
      typeof result.valid !== "boolean" || typeof result.readyForImport !== "boolean" ||
      !Array.isArray(result.errors) || !Array.isArray(result.warnings) ||
      !reconciliation || typeof reconciliation !== "object" || Array.isArray(reconciliation)) return false;
  const plan = reconciliation as Record<string, unknown>;
  return typeof plan.safeToPrepare === "boolean" &&
    typeof plan.requiresPrimaryAdminConfirmation === "boolean" &&
    Array.isArray(plan.items) && Array.isArray(plan.errors) && Array.isArray(plan.warnings);
}

export const cloudflareMigrationService = {
  async previewBackup(backup: LocalMigrationBackupV1): Promise<CloudflareMigrationPreview> {
    const response = await fetch("/api/migration/preview", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(backup),
    });

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const body = payload && typeof payload === "object" ? payload as { error?: unknown } : {};
      const code = typeof body.error === "string" ? body.error : "request_failed";
      const message = code === "authentication_required"
        ? "Session Cloudflare expirée. Veuillez vous reconnecter."
        : code === "forbidden"
          ? "Seul un administrateur peut vérifier une sauvegarde sur le serveur."
          : code === "backup_too_large"
            ? "La sauvegarde dépasse la limite serveur de 50 Mo."
            : code;
      throw new CloudflareMigrationPreviewError(message, response.status, code);
    }

    if (!isPreviewResponse(payload)) {
      throw new CloudflareMigrationPreviewError(
        "La réponse de prévisualisation Cloudflare est invalide.",
        502,
        "invalid_migration_preview_response",
      );
    }
    return payload;
  },
};
