import assert from "node:assert/strict";
import test from "node:test";
import type { EmployeeScheduleConfig } from "../src/core/types";
import { createScheduleService } from "../src/services/scheduleService";

test("schedule service delegates reads and saves with the acting manager", () => {
  const schedules = [{ userId: "employee-1", employeeName: "Employee", plannedStart: "08:00", plannedEnd: "17:00", restDays: [] }] as EmployeeScheduleConfig[];
  const actor = { id: "manager-1" } as never;
  const calls: string[] = [];
  const adapter = {
    getSchedules() { calls.push("read"); return schedules; },
    saveEmployeeSchedule(schedule: EmployeeScheduleConfig, reviewer?: unknown) {
      calls.push(`save:${schedule.userId}:${(reviewer as { id?: string })?.id}`);
      return schedules;
    },
  };
  const service = createScheduleService(adapter as never);
  assert.deepEqual(service.getSchedules(), schedules);
  assert.deepEqual(service.saveSchedule(schedules[0], actor), schedules);
  assert.deepEqual(calls, ["read", "save:employee-1:manager-1"]);
});
