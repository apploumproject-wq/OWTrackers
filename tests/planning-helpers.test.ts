import assert from "node:assert/strict";
import test from "node:test";
import type { PlanningManualRow } from "../src/core/types";
import { buildPlanningWeekData } from "../src/domain/planningHelpers";

function manualRow(dateYmd: string, slotIndex: number, patch: Partial<PlanningManualRow> = {}): PlanningManualRow {
  return {
    id: `row-${dateYmd}-${slotIndex}`,
    weekStartYmd: "2026-12-28",
    dateYmd,
    slotIndex,
    matricule: "OW-0007",
    employeeName: "Alex Martin",
    startTime: "08:30",
    endTime: "17:00",
    motif: "Remplacement",
    remplacant: "Sam",
    updatedAt: "2026-12-30T10:00:00.000Z",
    updatedByName: "Admin",
    ...patch,
  };
}

test("builds the five working days and normalizes the requested date to Monday", () => {
  const result = buildPlanningWeekData("2026-12-30", [], {});
  assert.equal(result.weekStartYmd, "2026-12-28");
  assert.equal(result.weekEndYmd, "2027-01-01");
  assert.deepEqual(result.days.map((day) => day.dateYmd), [
    "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01",
  ]);
  assert.ok(result.days.every((day) => day.manualRowCount === 10 && day.rows.length === 10));
});

test("respects stored row counts and expands to include the highest saved slot", () => {
  const result = buildPlanningWeekData(
    "2026-12-28",
    [manualRow("2026-12-29", 12)],
    { "2026-12-28": 8, "2026-12-29": 11, "2026-12-30": 14 },
  );
  assert.equal(result.days[0].manualRowCount, 10);
  assert.equal(result.days[1].manualRowCount, 13);
  assert.equal(result.days[2].manualRowCount, 14);
  assert.equal(result.days[1].rows[12].matricule, "OW-0007");
});

test("fills empty display fields for unsaved slots and preserves saved row values", () => {
  const result = buildPlanningWeekData("2026-12-28", [
    manualRow("2026-12-28", 2, { employeeName: "Jordan", motif: "" }),
  ], {});
  const day = result.days[0];
  assert.equal(day.rows[0].rowKey, "manual:2026-12-28:0");
  assert.equal(day.rows[0].employeeName, "");
  assert.equal(day.rows[2].employeeName, "Jordan");
  assert.equal(day.rows[2].matricule, "OW-0007");
  assert.equal(day.rows[2].motif, "");
});
