export interface UserProjectAssignmentStatement {
  bind(...values: unknown[]): UserProjectAssignmentStatement;
}

export interface UserProjectAssignmentDatabase {
  prepare(query: string): UserProjectAssignmentStatement;
}

export interface UserProjectAssignmentRow {
  record_id: string;
  payload: string;
  updated_at: string;
  owner_user_id: string | null;
}

export interface UserProjectAssignmentTarget {
  id: string;
  fullName: string;
  matricule?: string | null;
  teamId?: string | null;
}

export interface UserProjectAssignmentPlan {
  statements: UserProjectAssignmentStatement[];
  changedProjectIds: string[];
  updatedRows: UserProjectAssignmentRow[];
}

function nextUpdatedAt(now: string, previous: string): string {
  const nowMs = Date.parse(now);
  const previousMs = Date.parse(previous);
  if (!Number.isFinite(nowMs)) throw new Error("INVALID_PROJECT_ASSIGNMENT_TIMESTAMP");
  return new Date(Math.max(nowMs, Number.isFinite(previousMs) ? previousMs + 1 : nowMs)).toISOString();
}

function stringArray(value: unknown, code: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new Error(code);
  }
  return [...new Set(value as string[])];
}

/**
 * Reconciles one user's explicit project assignments using the same team,
 * addedEmployeeIds and excludedEmployeeIds rules as the local storage service.
 * The caller includes these statements in the same D1 batch as the user/schedule
 * mutation and its receipt.
 */
export function buildUserProjectAssignmentStatements(
  db: UserProjectAssignmentDatabase,
  target: UserProjectAssignmentTarget,
  desiredProjectIds: readonly string[],
  projectRows: readonly UserProjectAssignmentRow[],
  actorId: string,
  now: string,
  auditIds: readonly string[],
): UserProjectAssignmentPlan {
  if (!target.id.trim() || !actorId.trim()) throw new Error("INVALID_PROJECT_ASSIGNMENT_ACTOR");
  if (!Number.isFinite(Date.parse(now))) throw new Error("INVALID_PROJECT_ASSIGNMENT_TIMESTAMP");
  if (desiredProjectIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 128)) {
    throw new Error("INVALID_PROJECT_ASSIGNMENT_IDS");
  }
  const desired = new Set(desiredProjectIds);
  if (desired.size !== desiredProjectIds.length) throw new Error("DUPLICATE_PROJECT_ASSIGNMENT_ID");

  const parsed = projectRows.map((row) => {
    if (row.owner_user_id !== null || !row.record_id.trim() || !Number.isFinite(Date.parse(row.updated_at))) {
      throw new Error("INVALID_PROJECT_ASSIGNMENT_ROW");
    }
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(row.payload) as Record<string, unknown>;
    } catch {
      throw new Error("INVALID_PROJECT_ASSIGNMENT_PAYLOAD");
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.id !== row.record_id ||
        typeof payload.active !== "boolean") {
      throw new Error("INVALID_PROJECT_ASSIGNMENT_PAYLOAD");
    }
    return {
      row,
      payload,
      assignedTeamIds: stringArray(payload.assignedTeamIds ?? [], "INVALID_PROJECT_TEAM_IDS"),
      addedEmployeeIds: stringArray(payload.addedEmployeeIds ?? [], "INVALID_PROJECT_ADDED_EMPLOYEES"),
      excludedEmployeeIds: stringArray(payload.excludedEmployeeIds ?? [], "INVALID_PROJECT_EXCLUDED_EMPLOYEES"),
    };
  });
  const activeProjectIds = new Set(parsed.filter((item) => item.payload.active).map((item) => item.row.record_id));
  for (const id of desired) {
    if (!activeProjectIds.has(id)) throw new Error("INVALID_PROJECT_ASSIGNMENT");
  }

  const statements: UserProjectAssignmentStatement[] = [];
  const changedProjectIds: string[] = [];
  const updatedRows: UserProjectAssignmentRow[] = [];
  const teamId = typeof target.teamId === "string" ? target.teamId : "";
  const label = target.matricule?.trim() || target.id;

  for (const item of parsed) {
    if (!item.payload.active) continue;
    const inAssignedTeam = Boolean(teamId && item.assignedTeamIds.includes(teamId));
    const wantAssigned = desired.has(item.row.record_id);
    let nextAdded = item.addedEmployeeIds;
    let nextExcluded = item.excludedEmployeeIds;

    if (wantAssigned) {
      nextExcluded = item.excludedEmployeeIds.filter((id) => id !== target.id);
      if (!inAssignedTeam && !item.addedEmployeeIds.includes(target.id)) {
        nextAdded = [...item.addedEmployeeIds, target.id];
      }
    } else {
      nextAdded = item.addedEmployeeIds.filter((id) => id !== target.id);
      if (inAssignedTeam) {
        if (!item.excludedEmployeeIds.includes(target.id)) {
          nextExcluded = [...item.excludedEmployeeIds, target.id];
        }
      } else {
        nextExcluded = item.excludedEmployeeIds.filter((id) => id !== target.id);
      }
    }

    const changed = nextAdded.length !== item.addedEmployeeIds.length ||
      nextAdded.some((id, index) => id !== item.addedEmployeeIds[index]) ||
      nextExcluded.length !== item.excludedEmployeeIds.length ||
      nextExcluded.some((id, index) => id !== item.excludedEmployeeIds[index]);
    if (!changed) continue;

    const updatedAt = nextUpdatedAt(now, item.row.updated_at);
    const nextPayload = {
      ...item.payload,
      addedEmployeeIds: nextAdded,
      excludedEmployeeIds: nextExcluded,
      updatedAt,
    };
    const beforeJson = JSON.stringify(item.payload);
    const afterJson = JSON.stringify(nextPayload);
    updatedRows.push({
      record_id: item.row.record_id,
      payload: afterJson,
      updated_at: updatedAt,
      owner_user_id: null,
    });
    const auditId = auditIds[changedProjectIds.length];
    if (typeof auditId !== "string" || !auditId.trim()) throw new Error("INVALID_PROJECT_ASSIGNMENT_AUDIT_ID");

    statements.push(db.prepare(
      "UPDATE app_records SET payload = ?, updated_at = ?, updated_by = ? WHERE collection = 'projects' AND record_id = ? AND owner_user_id IS NULL AND updated_at = ? AND NOT EXISTS (SELECT 1 FROM migration_batches WHERE status IN ('running', 'failed'))"
    ).bind(afterJson, updatedAt, actorId, item.row.record_id, item.row.updated_at));
    statements.push(db.prepare(`
      INSERT INTO users (
        id, username, username_normalized, matricule, matricule_normalized,
        email, email_normalized, full_name, role, account_status, is_primary_admin,
        password_hash, profile_json, created_at, updated_at
      )
      SELECT id, username, username_normalized, matricule, matricule_normalized,
        email, email_normalized, full_name, role, account_status, is_primary_admin,
        password_hash, profile_json, created_at, updated_at
      FROM users WHERE is_primary_admin = 1 AND changes() = 0 LIMIT 1
    `).bind());
    statements.push(db.prepare(
      "INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, before_json, after_json, reason, created_at) VALUES (?, ?, 'project.assignments.sync', 'project', ?, ?, ?, ?, ?)"
    ).bind(auditId, actorId, item.row.record_id, beforeJson, afterJson,
      `Affectations projets · ${target.fullName} (${label})`, updatedAt));
    changedProjectIds.push(item.row.record_id);
  }

  return { statements, changedProjectIds, updatedRows };
}
