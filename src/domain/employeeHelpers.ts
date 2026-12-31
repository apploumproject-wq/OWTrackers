/**
 * Pure employee/project helpers shared by local and future server adapters.
 * These functions do not read storage or perform I/O.
 */

export interface EmployeeProjectAssignmentInput {
  id: string;
  teamId?: string | null;
}

export interface ProjectAssignmentInput {
  addedEmployeeIds: readonly string[];
  assignedTeamIds: readonly string[];
  excludedEmployeeIds: readonly string[];
}

/** Returns the next OW-#### candidate; the server must still enforce uniqueness. */
export function generateNextMatriculeCandidate(
  users: readonly { matricule?: string | null }[],
): string {
  let maxNum = 0;
  for (const user of users) {
    const matricule = (user.matricule ?? "").trim();
    const match = /^OW-(\\d+)$/i.exec(matricule);
    if (!match) continue;
    const value = Number.parseInt(match[1], 10);
    if (Number.isSafeInteger(value) && value > maxNum) maxNum = value;
  }
  return `OW-${String(maxNum + 1).padStart(4, "0")}`;
}

export function isEmployeeAssignedToProject(
  employee: EmployeeProjectAssignmentInput,
  project: ProjectAssignmentInput,
): boolean {
  if (project.addedEmployeeIds.includes(employee.id)) return true;
  return Boolean(
    employee.teamId &&
    project.assignedTeamIds.includes(employee.teamId) &&
    !project.excludedEmployeeIds.includes(employee.id)
  );
}
