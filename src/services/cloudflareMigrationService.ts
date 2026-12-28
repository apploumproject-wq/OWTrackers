/**
 * Explicit, read-only server preview for a local OWTrackers backup.
 *
 * Calling this function uploads the selected backup to the authenticated
 * Cloudflare Worker for validation and account reconciliation. It never
 * imports data. It is intentionally not invoked automatically or wired into
 * the React screens yet.
 */

import type { LocalMigrationBackupV1 } from "./localMigrationBackup";
import { buildMigrationImportPlan, type MigrationImportChunk } from "../../cloudflare/worker/migration-import-plan";
import { buildMigrationImportManifest, type MigrationImportManifest } from "../../cloudflare/worker/migration-import-manifest";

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
  remappingPlan: { valid: boolean; remappedUserCount: number; issues: Array<{ code: string; path: string }>; primaryAdminMappingRequiresConfirmation: boolean };
  relationshipReport: { valid: boolean; checkedReferenceCount: number; issues: Array<{ code: string; path: string }> };
  importPlan: { valid: boolean; totalRecordCount: number; countsByCollection: Record<string, number>; issues: Array<{ code: string; path: string }> };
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
  const remapping = result.remappingPlan as Record<string, unknown> | undefined;
  const relationships = result.relationshipReport as Record<string, unknown> | undefined;
  const importPlan = result.importPlan as Record<string, unknown> | undefined;
  return typeof plan.safeToPrepare === "boolean" &&
    typeof plan.requiresPrimaryAdminConfirmation === "boolean" &&
    Array.isArray(plan.items) && Array.isArray(plan.errors) && Array.isArray(plan.warnings) &&
    Boolean(remapping && typeof remapping.valid === "boolean" && Array.isArray(remapping.issues)) &&
    Boolean(relationships && typeof relationships.valid === "boolean" && Array.isArray(relationships.issues)) &&
    Boolean(importPlan && typeof importPlan.valid === "boolean" && Array.isArray(importPlan.issues));
}


export interface CloudflareMigrationBatch {
  batchId: string;
  status: "running" | "failed" | "completed" | "rolled_back";
  resumed: boolean;
  totalRecordCount?: number;
  chunkCount?: number;
  userMapping: Record<string, string>;
  newUserTargetIds: string[];
}

export interface CloudflareMigrationBatchState {
  batchId: string;
  status: string;
  sourceDigest: string;
  summary: Record<string, unknown>;
  totalRecordCount: number;
  importedRecordCount: number;
  chunkCount: number;
  importedChunkCount: number;
  chunks: Array<{
    chunkKey: string;
    target: string;
    collection: string;
    chunkIndex: number;
    recordCount: number;
    status: "imported" | "pending" | "conflict";
  }>;
}

export interface CloudflareMigrationProgress {
  batchId: string;
  importedChunkCount: number;
  chunkCount: number;
  importedRecordCount: number;
  totalRecordCount: number;
}

function migrationErrorMessage(code: string): string {
  if (code === "authentication_required") return "Session Cloudflare expirée. Veuillez vous reconnecter.";
  if (code === "forbidden") return "Seul un administrateur peut effectuer cette opération.";
  if (code === "migration_in_progress") return "Une migration est déjà en cours. Reprenez-la avant d'en démarrer une autre.";
  if (code === "user_chunks_required_first") return "Les nouveaux comptes doivent être importés avant les données qui les utilisent.";
  if (code === "chunk_does_not_match_manifest") return "Le lot envoyé ne correspond pas à la sauvegarde validée.";
  if (code === "migration_chunks_incomplete") return "Certains lots n'ont pas encore été confirmés par le serveur.";
  if (code === "chunk_receipt_conflict") return "Un reçu de lot est différent de celui attendu. L'import est suspendu.";
  if (code === "import_record_conflict") return "Une donnée existe déjà ou ne respecte pas les relations attendues. Aucune ligne de ce lot n'a été importée.";
  if (code === "rollback_precondition_failed") return "Le retour arrière a été refusé : des données ont changé depuis l'import. Aucune ligne n'a été supprimée.";
  if (code === "source_digest_mismatch") return "Le fichier sélectionné n'est pas exactement celui qui a été prévisualisé.";
  if (code === "migration_state_manifest_mismatch") return "L’état de migration sur le serveur ne correspond plus à la sauvegarde sélectionnée.";
  if (code === "migration_state_conflict") return "Les métadonnées du lot sont incohérentes. L’import est bloqué pour protéger les données.";
  if (code === "migration_destination_conflict") return "Certaines données existent déjà dans Cloudflare. Aucun enregistrement n’a été importé et le lot a été libéré ; vérifiez les éléments en conflit avant de recommencer.";
  if (code === "migration_destination_preflight_failed") return "Le contrôle préalable de Cloudflare a échoué. Aucun enregistrement n’a été importé et le lot a été libéré ; vous pouvez réessayer après vérification.";
  if (code === "migration_not_rollbackable") return "Ce lot n’est pas dans un état permettant un retour arrière.";
  return code;
}

async function postMigrationJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let payload: unknown;
  try { payload = await response.json(); } catch { payload = null; }
  if (!response.ok) {
    const code = payload && typeof payload === "object" && typeof (payload as { error?: unknown }).error === "string"
      ? (payload as { error: string }).error : "request_failed";
    throw new CloudflareMigrationPreviewError(migrationErrorMessage(code), response.status, code);
  }
  return payload as T;
}

function buildCandidateMapping(
  backup: LocalMigrationBackupV1,
  preview: CloudflareMigrationPreview,
): { userMapping: Record<string, string>; primaryAdminSourceId: string; primaryAdminTargetId: string } {
  const accountsValue = backup.entries.owtrackers_accounts_v2;
  const sourceAccounts = Array.isArray(accountsValue) ? accountsValue as Array<Record<string, unknown>> : [];
  const primaryAccounts = sourceAccounts.filter((account) => account.isPrimaryAdmin === true);
  if (primaryAccounts.length !== 1) throw new Error("La sauvegarde doit contenir exactement un administrateur principal.");

  const userMapping: Record<string, string> = {};
  for (const item of preview.accountReconciliation.items) {
    if (item.status === "create_new") userMapping[item.sourceUserId] = item.sourceUserId;
    else if (item.targetUserId) userMapping[item.sourceUserId] = item.targetUserId;
  }
  return {
    userMapping,
    primaryAdminSourceId: String(primaryAccounts[0].id ?? ""),
    primaryAdminTargetId: preview.accountReconciliation.primaryAdminTargetId ?? "",
  };
}

export const cloudflareMigrationService = {
  async prepareBackup(
    backup: LocalMigrationBackupV1,
    preview: CloudflareMigrationPreview,
    confirmPrimaryAdmin: boolean,
  ): Promise<{ batch: CloudflareMigrationBatch; plan: ReturnType<typeof buildMigrationImportPlan>; manifest: MigrationImportManifest }> {
    if (!confirmPrimaryAdmin) throw new Error("La confirmation explicite de l’administrateur principal est obligatoire.");
    if (!preview.valid) throw new Error("La sauvegarde doit être valide avant la préparation.");
    const candidate = buildCandidateMapping(backup, preview);
    const batch = await postMigrationJson<CloudflareMigrationBatch>("/api/migration/prepare", {
      backup,
      sourceDigest: preview.digest,
      primaryAdminSourceId: candidate.primaryAdminSourceId,
      primaryAdminTargetId: candidate.primaryAdminTargetId,
      userMapping: candidate.userMapping,
    });
    if (!batch.batchId || !["running", "failed", "completed"].includes(batch.status) ||
        !batch.userMapping || typeof batch.userMapping !== "object" || Array.isArray(batch.userMapping) ||
        Object.entries(batch.userMapping).some(([key, value]) => !key.trim() || typeof value !== "string" || !value.trim()) ||
        !Array.isArray(batch.newUserTargetIds) || batch.newUserTargetIds.some((id) => typeof id !== "string" || !id.trim())) {
      throw new CloudflareMigrationPreviewError("La réponse de préparation Cloudflare est invalide.", 502, "invalid_migration_prepare_response");
    }
    const plan = buildMigrationImportPlan(backup.entries, batch.userMapping, new Set(batch.newUserTargetIds));
    if (!plan.valid) {
      throw new CloudflareMigrationPreviewError(
        "Le plan local reconstruit ne correspond pas au mapping enregistré sur le serveur.",
        409,
        "migration_state_manifest_mismatch",
      );
    }
    const manifest = await buildMigrationImportManifest(plan, preview.digest);
    if ((batch.totalRecordCount !== undefined && batch.totalRecordCount !== manifest.totalRecordCount) ||
        (batch.chunkCount !== undefined && batch.chunkCount !== manifest.chunks.length)) {
      throw new CloudflareMigrationPreviewError(
        "Le manifeste reconstruit ne correspond pas au lot conservé sur le serveur.",
        409,
        "migration_state_manifest_mismatch",
      );
    }
    return { batch, plan, manifest };
  },

  async getBatchState(batchId: string): Promise<CloudflareMigrationBatchState> {
    const response = await fetch(`/api/migration/state?batchId=${encodeURIComponent(batchId)}`, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    let payload: unknown;
    try { payload = await response.json(); } catch { payload = null; }
    if (!response.ok) {
      const code = payload && typeof payload === "object" && typeof (payload as { error?: unknown }).error === "string"
        ? (payload as { error: string }).error : "request_failed";
      throw new CloudflareMigrationPreviewError(migrationErrorMessage(code), response.status, code);
    }
    return payload as CloudflareMigrationBatchState;
  },

  async uploadChunk(batchId: string, chunk: MigrationImportChunk, contentDigest: string): Promise<{ status: string }> {
    return postMigrationJson("/api/migration/chunk", { batchId, chunk, contentDigest });
  },

  async finalizeBatch(batchId: string): Promise<{ status: "completed"; alreadyCompleted: boolean }> {
    return postMigrationJson("/api/migration/finalize", { batchId });
  },

  async rollbackBackup(
    batchId: string,
    backup: LocalMigrationBackupV1,
    sourceDigest: string,
    confirmRollback: boolean,
  ): Promise<{ status: "rolled_back"; alreadyRolledBack: boolean }> {
    if (!confirmRollback) throw new Error("La confirmation explicite du retour arrière est obligatoire.");
    return postMigrationJson("/api/migration/rollback", { batchId, backup, sourceDigest });
  },

  async importBackup(
    backup: LocalMigrationBackupV1,
    preview: CloudflareMigrationPreview,
    confirmPrimaryAdmin: boolean,
    onProgress?: (progress: CloudflareMigrationProgress) => void,
    onBatchReady?: (batch: CloudflareMigrationBatch) => void,
  ): Promise<{ batchId: string; alreadyCompleted: boolean }> {
    const { batch, plan, manifest } = await cloudflareMigrationService.prepareBackup(backup, preview, confirmPrimaryAdmin);
    onBatchReady?.(batch);
    if (batch.status === "completed") return { batchId: batch.batchId, alreadyCompleted: true };
    const state = await cloudflareMigrationService.getBatchState(batch.batchId);
    if (state.sourceDigest !== preview.digest ||
        state.chunkCount !== manifest.chunks.length ||
        state.totalRecordCount !== manifest.totalRecordCount ||
        state.chunks.length !== manifest.chunks.length ||
        manifest.chunks.some((expected) => {
          const actual = state.chunks.find((item) => item.chunkKey === expected.chunkKey);
          return !actual || actual.target !== expected.target || actual.collection !== expected.collection ||
            actual.chunkIndex !== expected.chunkIndex || actual.recordCount !== expected.recordCount;
        })) {
      throw new CloudflareMigrationPreviewError(
        "L'état serveur ne correspond pas au manifeste local de cette sauvegarde.",
        409,
        "migration_state_manifest_mismatch",
      );
    }
    const stateByKey = new Map(state.chunks.map((chunk) => [chunk.chunkKey, chunk]));
    let importedChunkCount = state.importedChunkCount;
    let importedRecordCount = state.importedRecordCount;
    onProgress?.({
      batchId: batch.batchId,
      importedChunkCount,
      chunkCount: manifest.chunks.length,
      importedRecordCount,
      totalRecordCount: manifest.totalRecordCount,
    });

    for (const chunk of plan.chunks) {
      const expected = manifest.chunks.find((item) => item.chunkKey === chunk.chunkKey);
      const current = stateByKey.get(chunk.chunkKey);
      if (!expected) throw new Error("Le manifeste local ne contient pas le lot " + chunk.chunkKey);
      if (current?.status === "conflict") {
        throw new CloudflareMigrationPreviewError("Un reçu de lot est en conflit. L'import est suspendu.", 409, "chunk_receipt_conflict");
      }
      if (current?.status === "imported") continue;
      await cloudflareMigrationService.uploadChunk(batch.batchId, chunk, expected.contentDigest);
      importedChunkCount += 1;
      importedRecordCount += chunk.records.length;
      onProgress?.({
        batchId: batch.batchId,
        importedChunkCount,
        chunkCount: manifest.chunks.length,
        importedRecordCount,
        totalRecordCount: manifest.totalRecordCount,
      });
    }

    await cloudflareMigrationService.finalizeBatch(batch.batchId);
    return { batchId: batch.batchId, alreadyCompleted: false };
  },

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
