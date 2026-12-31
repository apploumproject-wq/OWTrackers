import type { AppUser, PlanningWeekData } from "../core/types";
import { storageService } from "./storageService";

type PlanningStoragePort = Pick<
  typeof storageService,
  | "getPlanningWeekData"
  | "savePlanningManualRow"
  | "addPlanningDayRow"
  | "deletePlanningManualRow"
>;

export interface PlanningService {
  getWeek(weekStartYmd: string, actor: AppUser): { data?: PlanningWeekData; error?: string };
  saveManualRow(
    input: Parameters<typeof storageService.savePlanningManualRow>[0],
    actor: AppUser,
  ): ReturnType<typeof storageService.savePlanningManualRow>;
  addDayRow(
    weekStartYmd: string,
    dateYmd: string,
    actor: AppUser,
  ): ReturnType<typeof storageService.addPlanningDayRow>;
  deleteManualRow(
    weekStartYmd: string,
    dateYmd: string,
    slotIndex: number,
    actor: AppUser,
  ): ReturnType<typeof storageService.deletePlanningManualRow>;
}

/**
 * Application boundary for Planning. The local adapter preserves existing
 * behavior while the UI no longer depends directly on storageService.
 */
export function createPlanningService(storage: PlanningStoragePort): PlanningService {
  return Object.freeze({
    getWeek: (weekStartYmd: string, actor: AppUser) => storage.getPlanningWeekData(weekStartYmd, actor),
    saveManualRow: (input: Parameters<typeof storageService.savePlanningManualRow>[0], actor: AppUser) =>
      storage.savePlanningManualRow(input, actor),
    addDayRow: (weekStartYmd: string, dateYmd: string, actor: AppUser) =>
      storage.addPlanningDayRow(weekStartYmd, dateYmd, actor),
    deleteManualRow: (weekStartYmd: string, dateYmd: string, slotIndex: number, actor: AppUser) =>
      storage.deletePlanningManualRow(weekStartYmd, dateYmd, slotIndex, actor),
  });
}

export const planningService = createPlanningService(storageService);
