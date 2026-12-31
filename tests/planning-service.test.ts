import assert from "node:assert/strict";
import test from "node:test";
import type { AppUser, PlanningWeekData } from "../src/core/types";
import { createPlanningService } from "../src/services/planningService";

const actor = { id: "admin-1", fullName: "Admin", role: "admin" } as AppUser;
const week: PlanningWeekData = { weekStartYmd: "2026-12-28", weekEndYmd: "2027-01-01", days: [] };

test("Planning application service delegates reads and mutations to its injected adapter", () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const adapter = {
    getPlanningWeekData: (...args: unknown[]) => {
      calls.push({ method: "getPlanningWeekData", args });
      return { data: week };
    },
    savePlanningManualRow: (...args: unknown[]) => {
      calls.push({ method: "savePlanningManualRow", args });
      return {};
    },
    addPlanningDayRow: (...args: unknown[]) => {
      calls.push({ method: "addPlanningDayRow", args });
      return { count: 11 };
    },
    deletePlanningManualRow: (...args: unknown[]) => {
      calls.push({ method: "deletePlanningManualRow", args });
      return {};
    },
  };

  const service = createPlanningService(adapter as never);
  assert.deepEqual(service.getWeek("2026-12-30", actor), { data: week });
  assert.deepEqual(service.saveManualRow({
    weekStartYmd: "2026-12-28",
    dateYmd: "2026-12-29",
    slotIndex: 0,
    matricule: "OW-0001",
    employeeName: "Employee",
    startTime: "08:00",
    endTime: "17:00",
    motif: "",
    remplacant: "",
  }, actor), {});
  assert.deepEqual(service.addDayRow("2026-12-28", "2026-12-29", actor), { count: 11 });
  assert.deepEqual(service.deleteManualRow("2026-12-28", "2026-12-29", 0, actor), {});
  assert.deepEqual(calls.map((call) => call.method), [
    "getPlanningWeekData",
    "savePlanningManualRow",
    "addPlanningDayRow",
    "deletePlanningManualRow",
  ]);
  assert.deepEqual(calls[0].args, ["2026-12-30", actor]);
  assert.equal(calls[2].args[1], "2026-12-29");
});
