import type { PlanningManualRow, PlanningWeekData, PlanningDisplayRow } from '../core/types';
import { getMondayOfWeekYmd, getWeekDaysYmd } from '../utils/formatters';

/**
 * Builds the display model for a five-day planning week without storage or UI access.
 * Shared by local and future server-backed repositories.
 */
export function buildPlanningWeekData(
  weekStartYmdInput: string,
  manualRows: readonly PlanningManualRow[],
  dayRowCounts: Readonly<Record<string, number>>,
): PlanningWeekData {
  const weekStartYmd = getMondayOfWeekYmd(weekStartYmdInput);
  const weekDays = getWeekDaysYmd(weekStartYmd);
  const weekEndYmd = weekDays[weekDays.length - 1].dateYmd;

  const days = weekDays.map((day) => {
    const manualForDay = manualRows.filter((row) => row.dateYmd === day.dateYmd);
    const highestSlot = manualForDay.reduce((max, row) => Math.max(max, row.slotIndex), -1);
    const storedCount = dayRowCounts[day.dateYmd] ?? 10;
    const manualRowCount = Math.max(10, storedCount, highestSlot + 1);

    const rows: PlanningDisplayRow[] = Array.from({ length: manualRowCount }, (_, slotIndex) => {
      const existing = manualForDay.find((row) => row.slotIndex === slotIndex);
      return {
        rowKey: `manual:${day.dateYmd}:${slotIndex}`,
        source: 'manual',
        dateYmd: day.dateYmd,
        slotIndex,
        matricule: existing?.matricule ?? '',
        employeeName: existing?.employeeName ?? '',
        startTime: existing?.startTime ?? '',
        endTime: existing?.endTime ?? '',
        motif: existing?.motif ?? '',
        remplacant: existing?.remplacant ?? '',
      };
    });

    return {
      dateYmd: day.dateYmd,
      dayLabel: day.dayLabel,
      shortDate: day.shortDate,
      manualRowCount,
      rows,
    };
  });

  return { weekStartYmd, weekEndYmd, days };
}
