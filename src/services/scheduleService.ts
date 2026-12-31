import type { AppUser, EmployeeScheduleConfig } from "../core/types";
import { storageService } from "./storageService";

type ScheduleStoragePort = Pick<typeof storageService, "getSchedules" | "saveEmployeeSchedule">;

export interface ScheduleService {
  getSchedules(): EmployeeScheduleConfig[];
  saveSchedule(schedule: EmployeeScheduleConfig, actor?: AppUser): EmployeeScheduleConfig[];
}

/** Application boundary for employee schedule reads and manager updates. */
export function createScheduleService(storage: ScheduleStoragePort): ScheduleService {
  return Object.freeze({
    getSchedules: () => storage.getSchedules(),
    saveSchedule: (schedule: EmployeeScheduleConfig, actor?: AppUser) =>
      storage.saveEmployeeSchedule(schedule, actor),
  });
}

export const scheduleService = createScheduleService(storageService);
