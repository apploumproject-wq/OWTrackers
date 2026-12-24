import assert from "node:assert/strict";
import test from "node:test";
import { completeActiveShiftTimer } from "../cloudflare/worker/shift-activity";
import { createEmptyShiftState } from "../cloudflare/worker/shift-state";

const endedAt = "2026-12-24T12:10:00.000Z";
const actor = { id: "employee-1", fullName: "Employee One", profile: { teamId: "team-1" } };

test("completes treatment, validates required fields and creates a quality control record", () => {
  const current = {
    ...createEmptyShiftState("employee-1"),
    serviceStatus: "in_treatment" as const,
    shiftStartTime: "2026-12-24T11:00:00.000Z",
    presenceAnchorAt: "2026-12-24T12:00:00.000Z",
    activeTimer: {
      id: "activity-1", type: "traitement", startedAt: "2026-12-24T12:00:00.000Z",
      projectId: "project-1", projectName: "Project One",
      formVersionId: "form-1", formVersionNumber: 1,
      formFieldsSnapshot: [{ id: "field-1", label: "Reference", type: "short_text", active: true, required: true }],
      projectTasksSnapshot: [{ id: "task-1", name: "Task One" }],
      projectCompaniesSnapshot: [{ id: "company-1", name: "Company One" }],
      taskId: "task-1", companyId: "company-1",
      customResponses: { "field-1": "REF-123", unknown: "ignored" },
    },
  };
  const plan = completeActiveShiftTimer(current, actor, endedAt, 4, "qc-1");
  assert.equal(plan.activity.status, "en_controle");
  assert.equal(plan.activity.syncStatus, "synchronise");
  assert.equal(plan.activity.durationSeconds, 600);
  assert.equal(plan.activity.taskTitle, "Task One");
  assert.equal(plan.activity.clientName, "Company One");
  assert.deepEqual(plan.activity.customResponses, { "field-1": "REF-123" });
  assert.equal(plan.qualityRecord?.activityId, "activity-1");
  assert.equal(plan.qualityRecord?.status, "en_attente");
  assert.equal(plan.shiftState.serviceStatus, "present");
  assert.equal(plan.shiftState.productiveSecondsBase, 600);
  assert.equal(plan.shiftState.activeTimer, null);
  assert.equal(plan.dossiersToday, 5);
});

test("rejects treatment completion when a required field, task or company is missing", () => {
  const base = {
    ...createEmptyShiftState("employee-1"),
    activeTimer: {
      id: "activity-1", type: "traitement", startedAt: "2026-12-24T12:00:00.000Z",
      projectId: "project-1", projectName: "Project One",
      formVersionId: "form-1", formVersionNumber: 1,
      formFieldsSnapshot: [{ id: "field-1", type: "short_text", active: true, required: true }],
      projectTasksSnapshot: [{ id: "task-1", name: "Task One" }],
      projectCompaniesSnapshot: [{ id: "company-1", name: "Company One" }],
      taskId: "", companyId: "", customResponses: {},
    },
  };
  assert.throws(() => completeActiveShiftTimer(base, actor, endedAt, 0, "qc-1"), /REQUIRED_FORM_FIELD/);
  assert.throws(() => completeActiveShiftTimer({
    ...base,
    activeTimer: { ...base.activeTimer, customResponses: { "field-1": "ok" } },
  }, actor, endedAt, 0, "qc-1"), /TREATMENT_TASK_REQUIRED/);
});

test("completes pause timers and calculates overtime", () => {
  const current = {
    ...createEmptyShiftState("employee-1"),
    serviceStatus: "paused" as const,
    activeTimer: {
      id: "pause-1", type: "pause", startedAt: "2026-12-24T11:00:00.000Z",
      pauseSlot: "pause_matin", allowedDurationMinutes: 20,
      taskTitle: "Pause 1 — Matin", clientName: "Interne", dossierRef: "PAUSE_MATIN",
    },
  };
  const plan = completeActiveShiftTimer(current, actor, endedAt, 0, "qc-unused");
  assert.equal(plan.activity.durationSeconds, 4200);
  assert.equal(plan.activity.overtimeSeconds, 3000);
  assert.equal(plan.activity.status, "termine");
  assert.equal(plan.shiftState.pauseSecondsBase, 4200);
  assert.equal(plan.qualityRecord, null);
});

test("requires a custom reason for other outings and rejects future timer starts", () => {
  const current = {
    ...createEmptyShiftState("employee-1"),
    serviceStatus: "in_outing" as const,
    activeTimer: {
      id: "outing-1", type: "sortie", startedAt: "2026-12-24T12:00:00.000Z",
      outingReason: "autre", customReason: "", authorizationStatus: "en_attente",
    },
  };
  assert.throws(() => completeActiveShiftTimer(current, actor, endedAt, 0, "qc-unused"), /OUTING_CUSTOM_REASON_REQUIRED/);
  assert.throws(() => completeActiveShiftTimer({
    ...current,
    activeTimer: { ...current.activeTimer, startedAt: "2026-12-24T12:11:00.000Z", customReason: "Autre" },
  }, actor, endedAt, 0, "qc-unused"), /INVALID_TIMER_TIME_RANGE/);
});
