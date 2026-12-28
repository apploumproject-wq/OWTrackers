import React, { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Cloud, Loader2, LogIn, LogOut, RefreshCw, ShieldCheck, UploadCloud } from "lucide-react";
import { cloudflareAuthService, type CloudflareAuthUser } from "../../services/cloudflareAuthService";
import {
  cloudflareMigrationService,
  type CloudflareMigrationBatch,
  type CloudflareMigrationPreview,
  type CloudflareMigrationProgress,
} from "../../services/cloudflareMigrationService";
import {
  reconcileMigrationBackup,
  type MigrationBackupReconciliation,
} from "../../services/cloudflareReconciliationService";
import {
  parseLocalMigrationBackup,
  validateLocalMigrationBackup,
  type LocalMigrationBackupV1,
  type LocalMigrationValidationReport,
} from "../../services/localMigrationBackup";

type ConnectionState = "checking" | "unavailable" | "setup" | "login" | "ready";

export function CloudflareMigrationPanel() {
  const [connectionState, setConnectionState] = useState<ConnectionState>("checking");
  const [cloudUser, setCloudUser] = useState<CloudflareAuthUser | null>(null);
  const [setupSecret, setSetupSecret] = useState("");
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [backup, setBackup] = useState<LocalMigrationBackupV1 | null>(null);
  const [localReport, setLocalReport] = useState<LocalMigrationValidationReport | null>(null);
  const [preview, setPreview] = useState<CloudflareMigrationPreview | null>(null);
  const [fileName, setFileName] = useState("");
  const [confirmPrimaryAdmin, setConfirmPrimaryAdmin] = useState(false);
  const [batchId, setBatchId] = useState("");
  const [batchStatus, setBatchStatus] = useState("");
  const [progress, setProgress] = useState<CloudflareMigrationProgress | null>(null);
  const [batchUserMapping, setBatchUserMapping] = useState<Record<string, string> | null>(null);
  const [reconciliation, setReconciliation] = useState<MigrationBackupReconciliation | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const status = await cloudflareAuthService.getStatus();
        if (!active) return;
        if (!status.initialized) {
          setConnectionState("setup");
          return;
        }
        const user = await cloudflareAuthService.getCurrentUser();
        if (!active) return;
        setCloudUser(user);
        setConnectionState(user ? "ready" : "login");
      } catch {
        if (active) setConnectionState("unavailable");
      }
    };
    void load();
    return () => { active = false; };
  }, []);

  const handleSetup = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const user = await cloudflareAuthService.initializePrimaryAdmin({
        username,
        fullName,
        email,
        password,
        setupSecret,
      });
      setCloudUser(user);
      setConnectionState("ready");
      setSetupSecret("");
      setPassword("");
      setNotice("Compte administrateur Cloudflare initialisé. Le code et le mot de passe ne sont pas conservés dans le navigateur.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible d'initialiser le compte Cloudflare.");
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const user = await cloudflareAuthService.login(username, password);
      setCloudUser(user);
      setPassword("");
      setConnectionState("ready");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connexion Cloudflare impossible.");
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    setError("");
    try {
      await cloudflareAuthService.logout();
      setCloudUser(null);
      setConnectionState("login");
      setBatchId("");
      setBatchStatus("");
      setProgress(null);
      setBatchUserMapping(null);
      setReconciliation(null);
      setBackup(null);
      setLocalReport(null);
      setPreview(null);
      setFileName("");
      setConfirmPrimaryAdmin(false);
      setNotice("Session Cloudflare fermée.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de fermer la session Cloudflare.");
    } finally {
      setBusy(false);
    }
  };

  const handleSelectBackup = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    setError("");
    setNotice("");
    setBackup(null);
    setLocalReport(null);
    setPreview(null);
    setFileName("");
    setBatchId("");
    setBatchStatus("");
    setProgress(null);
    setBatchUserMapping(null);
    setReconciliation(null);
    setConfirmPrimaryAdmin(false);
    if (!file) return;
    if (file.size > 49 * 1024 * 1024) {
      setError("Fichier trop volumineux : la limite locale est de 49 Mo (marge pour la requête JSON).");
      event.target.value = "";
      return;
    }
    setBusy(true);
    try {
      const parsed = parseLocalMigrationBackup(await file.text());
      const local = validateLocalMigrationBackup(parsed);
      setBackup(parsed);
      setLocalReport(local);
      setFileName(file.name);
      if (!local.valid) {
        setError("La validation locale a détecté des erreurs. Corrigez-les avant la prévisualisation serveur.");
        return;
      }
      const remote = await cloudflareMigrationService.previewBackup(parsed);
      setPreview(remote);
      setNotice("Prévisualisation serveur terminée. Aucune donnée n'a encore été importée.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de lire ou vérifier cette sauvegarde.");
    } finally {
      setBusy(false);
      event.target.value = "";
    }
  };

  const canImport = Boolean(
    backup && preview && localReport?.valid && preview.valid && confirmPrimaryAdmin
  );

  const handleImport = async () => {
    if (!backup || !preview || !canImport || reconciling) return;
    setBusy(true);
    setError("");
    setNotice("");
    setBatchStatus("running");
    setBatchUserMapping(null);
    setReconciliation(null);
    let acquiredBatchId = "";
    try {
      const result = await cloudflareMigrationService.importBackup(
        backup,
        preview,
        true,
        (next: CloudflareMigrationProgress) => {
          setBatchId(next.batchId);
          setProgress(next);
        },
        (batch: CloudflareMigrationBatch) => {
          acquiredBatchId = batch.batchId;
          setBatchId(batch.batchId);
          setBatchStatus(batch.status);
          setBatchUserMapping({ ...batch.userMapping });
        },
      );
      setBatchId(result.batchId);
      setBatchStatus("completed");
      setNotice(result.alreadyCompleted
        ? "Cette sauvegarde avait déjà été importée et finalisée."
        : "Import terminé. Tous les lots ont été confirmés par le serveur.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "L'import a été interrompu. Vous pouvez le reprendre avec le même fichier.");
      if (acquiredBatchId) setBatchStatus("failed");
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async () => {
    if (!backup || !preview || !batchId || busy || reconciling) return;
    const confirmed = window.confirm(
      "Confirmez-vous le retour arrière ? Seules les données encore identiques à celles importées seront supprimées. Si elles ont changé, le serveur refusera toute suppression."
    );
    if (!confirmed) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await cloudflareMigrationService.rollbackBackup(batchId, backup, preview.digest, true);
      setBatchStatus("rolled_back");
      setReconciliation(null);
      setNotice(result.alreadyRolledBack ? "Ce lot avait déjà été annulé." : "Retour arrière terminé. Les données locales n'ont pas été modifiées.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Le retour arrière a été refusé ou a échoué.");
    } finally {
      setBusy(false);
    }
  };

  const handleReconcile = async () => {
    if (!backup || !batchUserMapping || batchStatus !== "completed" || reconciling || busy) return;
    setReconciling(true);
    setError("");
    setNotice("");
    try {
      const result = await reconcileMigrationBackup(backup, batchUserMapping);
      setReconciliation(result);
      setNotice(result.status === "matched"
        ? "Comparaison terminée : les données locales et Cloudflare correspondent."
        : result.status === "different"
          ? "Comparaison terminée : des différences ont été détectées. Aucune donnée n'a été modifiée."
          : "Comparaison incomplète : certaines données ou correspondances doivent être vérifiées.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de comparer la sauvegarde à Cloudflare.");
    } finally {
      setReconciling(false);
    }
  };

  const primaryAdminItem = preview?.accountReconciliation.items.find(
    (item) => item.status === "primary_admin_confirmation_required",
  );
  const primaryAdminSourceId = backup && Array.isArray(backup.entries.owtrackers_accounts_v2)
    ? (backup.entries.owtrackers_accounts_v2 as Array<{ id?: string; isPrimaryAdmin?: boolean }>).find((item) => item.isPrimaryAdmin === true)?.id
    : undefined;
  const primaryAdminTargetId = primaryAdminItem?.targetUserId ?? preview?.accountReconciliation.primaryAdminTargetId;

  return (
    <section className="bg-white dark:bg-[#292631] border border-slate-200 dark:border-[#393342] rounded-lg p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Cloud className="w-4 h-4 text-[#A83CE2]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">Migration vers Cloudflare</h2>
          </div>
          <p className="text-xs text-slate-500 dark:text-[#C8C2D0] mt-1">
            Connexion Cloudflare distincte de votre session locale. Cet import ne bascule pas encore l’application : elle continue d’utiliser le stockage local jusqu’au cutover complet.
          </p>
        </div>
        {cloudUser && (
          <button type="button" disabled={busy || reconciling} onClick={handleLogout} className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 dark:border-[#51495E] rounded-lg text-xs font-semibold text-slate-700 dark:text-white disabled:opacity-50">
            <LogOut className="w-3.5 h-3.5" /> Déconnexion
          </button>
        )}
      </div>

      {error && <div role="alert" className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/30 px-3 py-2.5 text-xs text-red-700 dark:text-red-300">{error}</div>}
      {notice && <div role="status" className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">{notice}</div>}

      {connectionState === "checking" && (
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-[#C8C2D0]"><Loader2 className="w-4 h-4 animate-spin" /> Vérification du serveur Cloudflare…</div>
      )}

      {connectionState === "unavailable" && (
        <div className="flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3 py-3 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>Le Worker Cloudflare n'est pas encore joignable sur cette adresse. Aucun compte ni import n'a été modifié. Cette section sera utilisable après le déploiement du Worker et de sa base D1.</span>
        </div>
      )}

      {connectionState === "setup" && (
        <form onSubmit={handleSetup} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2 flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-white"><ShieldCheck className="w-4 h-4 text-[#A83CE2]" /> Initialiser le premier administrateur Cloudflare</div>
          <label className="text-xs text-slate-600 dark:text-[#C8C2D0]">Identifiant<input required minLength={2} value={username} onChange={(e) => setUsername(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-[#51495E] bg-white dark:bg-[#211E27] px-3 py-2 text-sm text-slate-900 dark:text-white" /></label>
          <label className="text-xs text-slate-600 dark:text-[#C8C2D0]">Nom complet<input required minLength={2} value={fullName} onChange={(e) => setFullName(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-[#51495E] bg-white dark:bg-[#211E27] px-3 py-2 text-sm text-slate-900 dark:text-white" /></label>
          <label className="text-xs text-slate-600 dark:text-[#C8C2D0]">E-mail (facultatif)<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-[#51495E] bg-white dark:bg-[#211E27] px-3 py-2 text-sm text-slate-900 dark:text-white" /></label>
          <label className="text-xs text-slate-600 dark:text-[#C8C2D0]">Mot de passe (12 caractères min.)<input type="password" required minLength={12} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-[#51495E] bg-white dark:bg-[#211E27] px-3 py-2 text-sm text-slate-900 dark:text-white" /></label>
          <label className="sm:col-span-2 text-xs text-slate-600 dark:text-[#C8C2D0]">Code d'initialisation fourni lors de la configuration Cloudflare<input type="password" required value={setupSecret} onChange={(e) => setSetupSecret(e.target.value)} autoComplete="off" className="mt-1 w-full rounded-lg border border-slate-300 dark:border-[#51495E] bg-white dark:bg-[#211E27] px-3 py-2 text-sm text-slate-900 dark:text-white" /></label>
          <div className="sm:col-span-2 flex justify-end"><button disabled={busy} type="submit" className="inline-flex items-center gap-2 rounded-lg bg-[#A83CE2] hover:bg-[#7624A8] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />} Initialiser</button></div>
        </form>
      )}

      {connectionState === "login" && (
        <form onSubmit={handleLogin} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2 text-xs font-semibold text-slate-800 dark:text-white">Connexion administrateur Cloudflare</div>
          <label className="text-xs text-slate-600 dark:text-[#C8C2D0]">Identifiant<input required value={username} onChange={(e) => setUsername(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-[#51495E] bg-white dark:bg-[#211E27] px-3 py-2 text-sm text-slate-900 dark:text-white" /></label>
          <label className="text-xs text-slate-600 dark:text-[#C8C2D0]">Mot de passe<input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-[#51495E] bg-white dark:bg-[#211E27] px-3 py-2 text-sm text-slate-900 dark:text-white" /></label>
          <div className="sm:col-span-2 flex justify-end"><button disabled={busy} type="submit" className="inline-flex items-center gap-2 rounded-lg bg-[#A83CE2] hover:bg-[#7624A8] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />} Se connecter</button></div>
        </form>
      )}

      {connectionState === "ready" && cloudUser && (
        <div className="space-y-4">
          {cloudUser.role !== "admin" ? (
            <div className="text-xs text-red-700 dark:text-red-300">Le compte Cloudflare connecté doit avoir le rôle administrateur.</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-600 dark:text-[#C8C2D0]">Connecté en tant que <strong className="text-slate-900 dark:text-white">{cloudUser.fullName}</strong></span>
                <span className="text-[11px] font-semibold rounded bg-emerald-50 dark:bg-emerald-950/30 px-2 py-1 text-emerald-700 dark:text-emerald-300">Session sécurisée par cookie HttpOnly</span>
              </div>

              <div className="space-y-2">
                <label className="inline-flex items-center gap-2 px-4 py-2 border border-slate-300 dark:border-[#51495E] rounded-lg text-xs font-semibold text-slate-700 dark:text-white cursor-pointer hover:bg-slate-50 dark:hover:bg-[#211E27]">
                  <UploadCloud className="w-4 h-4" /> Choisir la sauvegarde JSON
                  <input type="file" accept=".json,application/json" onChange={handleSelectBackup} disabled={busy || reconciling} className="sr-only" />
                </label>
                {fileName && <p className="text-xs text-slate-500 dark:text-[#C8C2D0]">{fileName}</p>}
                <p className="text-[11px] text-amber-700 dark:text-amber-300">Attention : cette sauvegarde contient les empreintes de mots de passe des comptes. Le fichier JSON n’est pas chiffré : ne le partagez pas, conservez-le sur un support privé pendant la migration et supprimez-le après validation finale.</p>
                <p className="text-[11px] text-slate-500 dark:text-[#C8C2D0]">Le fichier complet, y compris les données de comptes nécessaires à la migration, est transmis au Worker Cloudflare pour validation. La prévisualisation ne fait aucune écriture ; l’import commence uniquement après confirmation.</p>
              </div>

              {localReport && (
                <div className="rounded-lg border border-slate-200 dark:border-[#51495E] p-3 space-y-1.5 text-xs">
                  <div className="font-semibold text-slate-900 dark:text-white">Contrôle local : {localReport.valid ? "valide" : "à corriger"}</div>
                  <div className="text-slate-600 dark:text-[#C8C2D0]">{localReport.keyCount} rubriques · {localReport.recordCount} enregistrements · {localReport.accountCount} comptes</div>
                  {localReport.issues.length > 0 && <ul className="list-disc pl-4 text-red-700 dark:text-red-300">{localReport.issues.map((issue, index) => <li key={index}>{issue.code} — {issue.message}</li>)}</ul>}
                </div>
              )}

              {preview && (
                <div className="rounded-lg border border-slate-200 dark:border-[#51495E] p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white"><CheckCircle2 className="w-4 h-4 text-emerald-600" /> Prévisualisation Cloudflare — aucune écriture</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="rounded bg-slate-50 dark:bg-[#211E27] p-2"><div className="text-slate-500 dark:text-[#C8C2D0]">Rubriques</div><strong>{preview.keyCount}</strong></div>
                    <div className="rounded bg-slate-50 dark:bg-[#211E27] p-2"><div className="text-slate-500 dark:text-[#C8C2D0]">Enregistrements</div><strong>{preview.recordCount}</strong></div>
                    <div className="rounded bg-slate-50 dark:bg-[#211E27] p-2"><div className="text-slate-500 dark:text-[#C8C2D0]">Comptes source</div><strong>{preview.accountCount}</strong></div>
                    <div className="rounded bg-slate-50 dark:bg-[#211E27] p-2"><div className="text-slate-500 dark:text-[#C8C2D0]">Enregistrements planifiés</div><strong>{preview.importPlan.valid ? preview.importPlan.totalRecordCount : "—"}</strong></div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-slate-800 dark:text-white">Rapprochement des comptes</div>
                    {preview.accountReconciliation.items.map((item) => (
                      <div key={item.sourceUserId} className="flex flex-wrap justify-between gap-2 text-[11px] border-b border-slate-100 dark:border-[#393342] py-1.5">
                        <span className="font-mono text-slate-700 dark:text-[#C8C2D0]">{item.sourceUserId}</span>
                        <span className={item.status === "conflict" ? "text-red-600 dark:text-red-300" : "text-slate-600 dark:text-[#C8C2D0]"}>{item.status} {item.targetUserId ? "→ " + item.targetUserId : ""}</span>
                      </div>
                    ))}
                  </div>
                  {localReport?.primaryAdminCount === 1 && (
                    <label className="flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                      <input type="checkbox" checked={confirmPrimaryAdmin} onChange={(e) => setConfirmPrimaryAdmin(e.target.checked)} className="mt-0.5 accent-[#A83CE2]" />
                      <span>{primaryAdminTargetId
                        ? <>Je confirme que l’administrateur principal source <strong>{primaryAdminItem?.sourceUserId ?? primaryAdminSourceId}</strong> sera rattaché au compte Cloudflare <strong>{primaryAdminTargetId}</strong>. Le mot de passe Cloudflare existant sera conservé.</>
                        : <>Je confirme la reprise avec la correspondance de l’administrateur principal déjà enregistrée sur le serveur.</>}</span>
                    </label>
                  )}
                  {preview.errors?.length ? <p className="text-xs text-red-700 dark:text-red-300">Erreurs du serveur : {preview.errors.join(", ")}</p> : null}
                  {!preview.remappingPlan.valid && <p className="text-xs text-amber-700 dark:text-amber-300">Le remappage courant présente des conflits ; une reprise utilisera le mapping original conservé sur le serveur.</p>}
                  {!preview.importPlan.valid && <p className="text-xs text-amber-700 dark:text-amber-300">Le plan calculé depuis la prévisualisation courante présente des conflits. Si un lot existe déjà pour cette sauvegarde, le serveur reprendra le mapping original enregistré ; sinon il refusera la préparation sans écrire de données.</p>}
                  {!preview.relationshipReport.valid && <p className="text-xs text-amber-700 dark:text-amber-300">Certaines relations de la prévisualisation sont invalides. Une reprise utilisera le manifeste original ; un nouvel import sera refusé par le serveur.</p>}
                  {preview.accountReconciliation.errors.length > 0 && <p className="text-xs text-red-700 dark:text-red-300">Conflits de comptes : {preview.accountReconciliation.errors.join(", ")}</p>}
                  {preview.accountReconciliation.warnings.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">Avertissements : {preview.accountReconciliation.warnings.join(", ")}</p>}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <span className="text-[11px] text-slate-500 dark:text-[#C8C2D0]">Empreinte : {preview.digest.slice(0, 12)}…</span>
                    <button type="button" onClick={handleImport} disabled={busy || reconciling || !canImport} className="inline-flex items-center gap-2 rounded-lg bg-[#A83CE2] hover:bg-[#7624A8] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
                      {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />} Importer / reprendre
                    </button>
                  </div>
                </div>
              )}

              {progress && (
                <div className="rounded-lg border border-slate-200 dark:border-[#51495E] p-3 space-y-2 text-xs">
                  <div className="flex justify-between gap-2"><span className="font-semibold text-slate-900 dark:text-white">Progression de l'import</span><span className="font-mono">{progress.importedChunkCount}/{progress.chunkCount} lots</span></div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-[#211E27] overflow-hidden"><div className="h-full bg-[#A83CE2]" style={{ width: progress.chunkCount ? (progress.importedChunkCount / progress.chunkCount * 100) + "%" : "100%" }} /></div>
                  <div className="text-slate-600 dark:text-[#C8C2D0]">{progress.importedRecordCount}/{progress.totalRecordCount} enregistrements confirmés · lot {progress.batchId}</div>
                </div>
              )}

              {batchId && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-[#51495E] p-3">
                  <div className="text-xs">
                    <div className="font-semibold text-slate-900 dark:text-white">Lot : <span className="font-mono">{batchId}</span></div>
                    <div className="text-slate-500 dark:text-[#C8C2D0]">État : {batchStatus || "à vérifier"}</div>
                  </div>
                  {batchStatus !== "rolled_back" && (
                    <button type="button" disabled={busy || reconciling || !preview || !backup} onClick={handleRollback} className="px-3 py-2 rounded-lg border border-red-300 dark:border-red-800 text-xs font-semibold text-red-700 dark:text-red-300 disabled:opacity-50">
                      Annuler cet import
                    </button>
                  )}
                </div>
              )}

              {batchStatus === "completed" && backup && batchUserMapping && (
                <div className="rounded-lg border border-slate-200 dark:border-[#51495E] p-3 space-y-2">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white">Vérification après import</div>
                  <p className="text-[11px] text-slate-500 dark:text-[#C8C2D0]">
                    Compare la sauvegarde importée aux données Cloudflare. Cette opération est strictement en lecture seule : elle ne modifie ni le stockage local ni la base distante.
                  </p>
                  <button type="button" disabled={busy || reconciling} onClick={handleReconcile} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-[#51495E] px-3 py-2 text-xs font-semibold text-slate-700 dark:text-white disabled:opacity-50">
                    {reconciling ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                    Comparer les données
                  </button>
                </div>
              )}

              {reconciliation && (
                <div className="rounded-lg border border-slate-200 dark:border-[#51495E] p-3 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-900 dark:text-white">Résultat de la comparaison</div>
                    <span className={reconciliation.status === "matched"
                      ? "rounded px-2 py-1 text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300"
                      : reconciliation.status === "different"
                        ? "rounded px-2 py-1 text-[11px] font-semibold bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300"
                        : "rounded px-2 py-1 text-[11px] font-semibold bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300"}>
                      {reconciliation.status === "matched" ? "Concordance complète" : reconciliation.status === "different" ? "Différences détectées" : "Vérification incomplète"}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="rounded bg-slate-50 dark:bg-[#211E27] p-2"><div className="text-slate-500 dark:text-[#C8C2D0]">Rubriques conformes</div><strong>{reconciliation.data.totals.matched}/{reconciliation.data.totals.compared}</strong></div>
                    <div className="rounded bg-slate-50 dark:bg-[#211E27] p-2"><div className="text-slate-500 dark:text-[#C8C2D0]">Comptes rapprochés</div><strong>{reconciliation.accounts.accounts.matched}/{reconciliation.accounts.accounts.localCount}</strong></div>
                    <div className="rounded bg-slate-50 dark:bg-[#211E27] p-2"><div className="text-slate-500 dark:text-[#C8C2D0]">Permissions superviseur</div><strong>{reconciliation.accounts.supervisorPermissions.equal ? "Conformes" : "Écart"}</strong></div>
                    <div className="rounded bg-slate-50 dark:bg-[#211E27] p-2"><div className="text-slate-500 dark:text-[#C8C2D0]">Accès Planning</div><strong>{reconciliation.accounts.planningAccess.equal ? "Conformes" : "Écart"}</strong></div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[11px] text-left">
                      <thead><tr className="border-b border-slate-200 dark:border-[#51495E] text-slate-500 dark:text-[#C8C2D0]"><th className="py-2 pr-3">Rubrique</th><th className="py-2 pr-3">État</th><th className="py-2 pr-3">Local</th><th className="py-2">Cloudflare</th></tr></thead>
                      <tbody>
                        {reconciliation.data.collections.map((item) => (
                          <tr key={item.collection} className="border-b border-slate-100 dark:border-[#393342]">
                            <td className="py-1.5 pr-3 font-mono text-slate-700 dark:text-[#C8C2D0]">{item.collection}</td>
                            <td className="py-1.5 pr-3">{item.status === "matched" ? "Conforme" : item.status === "different" ? "Différence" : "Incomplet"}</td>
                            <td className="py-1.5 pr-3">{item.localCount ?? "—"}</td>
                            <td className="py-1.5">{item.remoteCount ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {(reconciliation.accessIssues.length > 0 || reconciliation.planningIssues.length > 0 || reconciliation.accounts.issues.length > 0) && (
                    <div className="text-[11px] text-amber-700 dark:text-amber-300">
                      Contrôles à examiner : {reconciliation.accessIssues.length + reconciliation.planningIssues.length + reconciliation.accounts.issues.length}.
                    </div>
                  )}
                  {reconciliation.data.collections.some((item) => item.status !== "matched") && (
                    <div className="space-y-1.5 text-[11px]">
                      <div className="font-semibold text-slate-800 dark:text-white">Détails des écarts de données</div>
                      {reconciliation.data.collections.filter((item) => item.status !== "matched").map((item) => {
                        const details = [
                          ...item.missingRemoteIds.map((id) => "Absent de Cloudflare : " + id),
                          ...item.missingLocalIds.map((id) => "Absent du local : " + id),
                          ...item.mismatchedIds.map((id) => "Contenu différent : " + id),
                          ...item.duplicateLocalIds.map((id) => "ID local en double : " + id),
                          ...item.duplicateRemoteIds.map((id) => "ID Cloudflare en double : " + id),
                        ];
                        return (
                          <div key={item.collection} className="rounded bg-slate-50 dark:bg-[#211E27] p-2">
                            <div className="font-mono font-semibold">{item.collection} · {item.status}</div>
                            {details.length > 0 ? (
                              <ul className="list-disc pl-4 mt-1">
                                {details.slice(0, 10).map((detail, index) => <li key={index} className="break-all">{detail}</li>)}
                              </ul>
                            ) : <div className="mt-1">Rubrique ou enregistrements incomplets (local : {item.localCount ?? "—"}, Cloudflare : {item.remoteCount ?? "—"}).</div>}
                            {details.length > 10 && <div className="mt-1">… et {details.length - 10} autre(s) écart(s).</div>}
                            {(item.unkeyedLocalCount > 0 || item.unkeyedRemoteCount > 0) && <div>Enregistrements sans ID — local : {item.unkeyedLocalCount}, Cloudflare : {item.unkeyedRemoteCount}.</div>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {(reconciliation.accounts.accounts.missingInCloudflare.length > 0 ||
                    reconciliation.accounts.accounts.extraInCloudflare.length > 0 ||
                    reconciliation.accounts.accounts.different.length > 0 ||
                    reconciliation.accounts.supervisorPermissions.missingInCloudflare.length > 0 ||
                    reconciliation.accounts.supervisorPermissions.extraInCloudflare.length > 0 ||
                    reconciliation.accounts.planningAccess.missingInCloudflare.length > 0 ||
                    reconciliation.accounts.planningAccess.extraInCloudflare.length > 0 ||
                    reconciliation.accounts.issues.length > 0 ||
                    reconciliation.accessIssues.length > 0 ||
                    reconciliation.planningIssues.length > 0) && (
                    <div className="space-y-1.5 text-[11px]">
                      <div className="font-semibold text-slate-800 dark:text-white">Détails des comptes et accès</div>
                      {reconciliation.accounts.accounts.missingInCloudflare.slice(0, 10).map((id) => <div key={"missing-account-" + id}>Compte absent de Cloudflare : <span className="font-mono">{id}</span></div>)}
                      {reconciliation.accounts.accounts.extraInCloudflare.slice(0, 10).map((id) => <div key={"extra-account-" + id}>Compte supplémentaire dans Cloudflare : <span className="font-mono">{id}</span></div>)}
                      {reconciliation.accounts.accounts.different.slice(0, 10).map((item) => <div key={"different-account-" + item.id}>Compte <span className="font-mono">{item.id}</span> — champs différents : {item.fields.join(", ")}</div>)}
                      {reconciliation.accounts.supervisorPermissions.missingInCloudflare.map((id) => <div key={"missing-permission-" + id}>Permission superviseur absente de Cloudflare : {id}</div>)}
                      {reconciliation.accounts.supervisorPermissions.extraInCloudflare.map((id) => <div key={"extra-permission-" + id}>Permission superviseur supplémentaire dans Cloudflare : {id}</div>)}
                      {reconciliation.accounts.planningAccess.missingInCloudflare.map((id) => <div key={"missing-planning-" + id}>Accès Planning absent de Cloudflare : <span className="font-mono">{id}</span></div>)}
                      {reconciliation.accounts.planningAccess.extraInCloudflare.map((id) => <div key={"extra-planning-" + id}>Accès Planning supplémentaire dans Cloudflare : <span className="font-mono">{id}</span></div>)}
                      {[...reconciliation.accounts.issues, ...reconciliation.accessIssues, ...reconciliation.planningIssues].slice(0, 20).map((issue, index) => <div key={"issue-" + index}>{issue.code}</div>)}
                    </div>
                  )}
                  <p className="text-[10px] text-slate-500 dark:text-[#C8C2D0]">Le rapport n'affiche que des identifiants et des noms de champs en écart, jamais les valeurs métier, les mots de passe, hashes ou jetons.</p>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
