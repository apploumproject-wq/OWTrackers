import assert from "node:assert/strict";
import test from "node:test";
import { createQualityControlService } from "../src/services/qualityControlService";

test("quality-control service delegates scoped reads, project lists and evaluations", () => {
  const actor = { id: "supervisor-1" };
  const records = [{ id: "qc-1" }];
  const projects = [{ id: "project-1" }];
  const updated = { id: "qc-1", status: "valide" };
  const calls: string[] = [];
  const adapter = {
    getQualityControlsForUser(value: unknown) {
      calls.push("records");
      return { records, error: undefined };
    },
    evaluateQualityControl(id: string, payload: unknown, value: unknown) {
      calls.push(`evaluate:${id}`);
      return { records, updated, error: undefined };
    },
    getQualityControlProjectsForUser(value: unknown) {
      calls.push("projects");
      return projects;
    },
  };
  const service = createQualityControlService(adapter as never);

  assert.deepEqual(service.getForUser(actor as never).records, records);
  assert.deepEqual(service.getProjectsForUser(actor as never), projects);
  assert.equal(service.evaluate("qc-1", {} as never, actor as never).updated?.id, "qc-1");
  assert.deepEqual(calls, ["records", "projects", "evaluate:qc-1"]);
});
