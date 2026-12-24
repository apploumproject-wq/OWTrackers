import type { UserProjectAssignmentRow } from "./user-project-assignments";

export interface ExcelUserImportRow {
  rowNumber?: unknown;
  fullName?: unknown;
  matricule?: unknown;
  role?: unknown;
  rawRole?: unknown;
  rawProjects?: unknown;
  projectIds?: unknown;
}

export interface ExistingImportUser {
  matricule: string | null;
  username: string | null;
}

export interface PreparedExcelImportUser {
  rowNumber: number;
  id: string;
  fullName: string;
  matricule: string;
  role: "employee" | "supervisor" | "manager";
  roleLabel: string;
  provisionalPassword: string;
  profile: Record<string, unknown>;
  schedule: Record<string, unknown> | null;
  projectIds: string[];
  projectLabels: string[];
}

export interface RejectedExcelImportItem {
  rowNumber: number;
  fullName: string;
  matricule: string;
  reason: string;
}

export interface ExcelUserImportPlan {
  users: PreparedExcelImportUser[];
  createdAccounts: Array<{
    fullName: string;
    matricule: string;
    role: "employee" | "supervisor" | "manager";
    roleLabel: string;
    assignedProjects: string[];
    provisionalPassword: string;
  }>;
  rejectedItems: RejectedExcelImportItem[];
}

interface ProjectInfo {
  id: string;
  name: string;
  code: string;
  active: boolean;
}

function normalizeRole(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function resolveRole(row: ExcelUserImportRow): { role?: "employee" | "supervisor" | "manager"; error?: string } {
  const explicit = typeof row.role === "string" ? row.role.trim().toLowerCase() : "";
  if (explicit === "employee" || explicit === "supervisor" || explicit === "manager") return { role: explicit };
  if (explicit === "admin") return { error: "Le rôle Administrateur ne peut pas être attribué via import Excel." };
  const raw = row.rawRole ?? row.role;
  const normalized = normalizeRole(raw);
  if (["employe", "employes", "employee", "employees"].includes(normalized)) return { role: "employee" };
  if (["superviseur", "superviseurs", "supervisor", "supervisors"].includes(normalized)) return { role: "supervisor" };
  if (["manager", "managers"].includes(normalized)) return { role: "manager" };
  return { error: normalized ? "Rôle invalide. Valeurs autorisées : Employé, Superviseur, Manager." : "Rôle manquant (Employé, Superviseur ou Manager)." };
}

function parseProjects(
  row: ExcelUserImportRow,
  projects: ProjectInfo[],
): { ids: string[]; labels: string[]; error?: string } {
  const ids: string[] = [];
  const labels: string[] = [];
  const add = (project: ProjectInfo | undefined, token: string): string | null => {
    if (!project) return `Projet introuvable : "${token}".`;
    if (!project.active) return `Projet désactivé : "${project.name}" (${project.code}).`;
    if (!ids.includes(project.id)) {
      ids.push(project.id);
      labels.push(`${project.code} — ${project.name}`);
    }
    return null;
  };

  if (row.rawProjects !== undefined) {
    const raw = String(row.rawProjects ?? "").trim();
    if (!raw) return { ids, labels, error: "Projet manquant." };
    const tokens = raw.split(";").map((item) => item.trim()).filter(Boolean);
    for (const token of tokens) {
      const key = token.toLowerCase();
      const matched = projects.find((project) => project.code.trim().toLowerCase() === key) ??
        projects.find((project) => project.name.trim().toLowerCase() === key);
      const error = add(matched, token);
      if (error) return { ids: [], labels: [], error };
    }
  } else if (Array.isArray(row.projectIds) && row.projectIds.length > 0) {
    for (const value of row.projectIds) {
      const token = typeof value === "string" ? value : String(value ?? "");
      const matched = projects.find((project) => project.id === token);
      const error = add(matched, token);
      if (error) return { ids: [], labels: [], error };
    }
  } else {
    return { ids, labels, error: "Projet manquant." };
  }
  if (ids.length === 0) return { ids, labels, error: "Aucun projet valide trouvé." };
  if (ids.length > 20) return { ids: [], labels: [], error: "Maximum 20 projets par employé dans un lot d'import." };
  return { ids, labels };
}

/** Mirrors the local Excel import validation, without performing any writes. */
export function buildExcelUserImportPlan(
  rows: readonly ExcelUserImportRow[],
  existingUsers: readonly ExistingImportUser[],
  projectRows: readonly UserProjectAssignmentRow[],
  actorRole: "admin" | "manager",
  todayYmd: string,
): ExcelUserImportPlan {
  const knownMatricules = new Set(
    existingUsers.flatMap((user) => [user.matricule ?? "", user.username ?? ""])
      .map((value) => value.trim().toLowerCase()).filter(Boolean),
  );
  const projects: ProjectInfo[] = projectRows.map((row) => {
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(row.payload) as Record<string, unknown>; }
    catch { throw new Error("INVALID_IMPORT_PROJECT_CATALOG"); }
    if (!payload || payload.id !== row.record_id || typeof payload.name !== "string" ||
        typeof payload.code !== "string" || typeof payload.active !== "boolean") {
      throw new Error("INVALID_IMPORT_PROJECT_CATALOG");
    }
    return { id: row.record_id, name: payload.name, code: payload.code, active: payload.active };
  });

  const users: PreparedExcelImportUser[] = [];
  const createdAccounts: ExcelUserImportPlan["createdAccounts"] = [];
  const rejectedItems: RejectedExcelImportItem[] = [];

  rows.forEach((inputRow, index) => {
    const validRow = Boolean(inputRow && typeof inputRow === "object" && !Array.isArray(inputRow));
    const row: ExcelUserImportRow = validRow ? inputRow : {};
    const rowNumber = Number.isSafeInteger(row.rowNumber) && Number(row.rowNumber) > 0 ? Number(row.rowNumber) : index + 1;
    const cleanName = String(row.fullName ?? "").trim().replace(/\s+/g, " ");
    const cleanMatricule = String(row.matricule ?? "").trim();
    const matriculeKey = cleanMatricule.toLowerCase();
    const reject = (reason: string) => rejectedItems.push({
      rowNumber, fullName: cleanName, matricule: cleanMatricule, reason,
    });

    if (!validRow) {
      reject("Ligne invalide.");
      return;
    }
    if (cleanName.length < 2) {
      reject("Nom complet invalide.");
      return;
    }
    if (cleanMatricule.length < 2 || /\s/.test(cleanMatricule) || cleanMatricule.length > 80) {
      reject("Matricule invalide.");
      return;
    }
    if (knownMatricules.has(matriculeKey)) {
      reject("Matricule déjà existant dans OWTrackers (compte conservé).");
      return;
    }

    const resolvedRole = resolveRole(row);
    if (!resolvedRole.role) {
      reject(resolvedRole.error ?? "Rôle invalide.");
      return;
    }
    if (resolvedRole.role === "manager" && actorRole !== "admin") {
      reject("Rôle non autorisé : seul un administrateur peut importer un compte Manager.");
      return;
    }

    const resolvedProjects = parseProjects(row, projects);
    if (resolvedProjects.error) {
      reject(resolvedProjects.error);
      return;
    }

    knownMatricules.add(matriculeKey);
    const role = resolvedRole.role;
    const roleLabel = role === "employee" ? "Employé" : role === "supervisor" ? "Superviseur" : "Manager";
    const provisionalPassword = `2026-OWT-${cleanMatricule}`;
    const profile: Record<string, unknown> = {
      jobTitle: roleLabel,
      hireDate: todayYmd,
      site: "Siège",
      teamId: "",
      supervisorId: "",
      plannedStart: "08:30",
      plannedEnd: "17:00",
      restDays: ["Samedi", "Dimanche"],
      status: "absent",
      dossiersToday: 0,
      presenceSecondsToday: 0,
      productiveSecondsToday: 0,
      pauseSecondsToday: 0,
    };
    const id = ""; // Assigned by the Worker route after validation.
    const schedule = role === "employee" || role === "supervisor"
      ? {
          userId: id,
          employeeName: cleanName,
          matricule: cleanMatricule,
          teamId: "",
          teamName: "",
          plannedStart: "08:30",
          plannedEnd: "17:00",
          restDays: ["Samedi", "Dimanche"],
          isCustom: false,
        }
      : null;

    users.push({
      rowNumber, id, fullName: cleanName, matricule: cleanMatricule, role, roleLabel,
      provisionalPassword, profile, schedule,
      projectIds: resolvedProjects.ids, projectLabels: resolvedProjects.labels,
    });
    createdAccounts.push({
      fullName: cleanName, matricule: cleanMatricule, role, roleLabel,
      assignedProjects: resolvedProjects.labels, provisionalPassword,
    });
  });

  return { users, createdAccounts, rejectedItems };
}
