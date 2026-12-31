import type { ActivityRecord, ManagedEmployee, ProjectRecord } from "../core/types";
import { storageService } from "./storageService";

type EmployeeStoragePort = Pick<
  typeof storageService,
  | "generateNextMatricule"
  | "isEmployeeAssignedToProject"
  | "getActivitiesForUser"
>;

export interface EmployeeManagementService {
  generateMatriculeCandidate(): string;
  isAssignedToProject(employee: ManagedEmployee, project: ProjectRecord): boolean;
  getActivities(userId: string): ActivityRecord[];
}

/** Local adapter behind the employee-management UI application boundary. */
export function createEmployeeManagementService(
  storage: EmployeeStoragePort,
): EmployeeManagementService {
  return Object.freeze({
    generateMatriculeCandidate: () => storage.generateNextMatricule(),
    isAssignedToProject: (employee: ManagedEmployee, project: ProjectRecord) =>
      storage.isEmployeeAssignedToProject(employee, project),
    getActivities: (userId: string) => storage.getActivitiesForUser(userId),
  });
}

export const employeeManagementService = createEmployeeManagementService(storageService);
