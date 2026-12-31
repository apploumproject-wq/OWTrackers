import assert from "node:assert/strict";
import test from "node:test";
import { createProjectManagementService } from "../src/services/projectManagementService";

test("project-management service delegates project and form operations", () => {
  const projects = [{ id: "project-1" }];
  const templates = [{ id: "template-1" }];
  const calls: string[] = [];
  const adapter = Object.fromEntries([
    "getProjects", "getProjectsForUser", "getFormTemplates", "createProject",
    "addProjectCompany", "updateProjectCompany", "removeProjectCompany",
    "addProjectTask", "updateProjectTask", "removeProjectTask", "updateProjectInfo",
    "toggleProjectActive", "updateProjectAssignments", "toggleEmployeeAssignmentOnProject",
    "publishProjectFormVersion", "createFormTemplate", "updateFormTemplate",
  ].map((method) => [method, (...args: unknown[]) => {
    calls.push(`${method}:${args.length}`);
    if (method === "getProjects" || method === "getProjectsForUser") return projects;
    if (method === "getFormTemplates") return templates;
    return { projects, templates };
  }]));
  const service = createProjectManagementService(adapter as never);
  assert.deepEqual(service.getProjects(), projects);
  assert.deepEqual(service.getProjectsForUser({} as never), projects);
  assert.deepEqual(service.getFormTemplates(), templates);
  assert.deepEqual(service.createProject({ name: "Demo" } as never, {} as never).projects, projects);
  assert.deepEqual(service.addProjectCompany("project-1", "Client", {} as never).projects, projects);
  assert.deepEqual(service.updateProjectCompany("project-1", "company-1", "Client 2", {} as never).projects, projects);
  assert.deepEqual(service.removeProjectCompany("project-1", "company-1", {} as never).projects, projects);
  assert.deepEqual(service.addProjectTask("project-1", "Task", {} as never).projects, projects);
  assert.deepEqual(service.updateProjectTask("project-1", "task-1", "Task 2", {} as never).projects, projects);
  assert.deepEqual(service.removeProjectTask("project-1", "task-1", {} as never).projects, projects);
  assert.deepEqual(service.updateProjectInfo("project-1", { name: "Demo", code: "D", description: "" }, {} as never).projects, projects);
  assert.deepEqual(service.toggleProjectActive("project-1", true, {} as never).projects, projects);
  assert.deepEqual(service.updateProjectAssignments("project-1", { assignedTeamIds: [], addedEmployeeIds: [], excludedEmployeeIds: [] }, {} as never).projects, projects);
  assert.deepEqual(service.toggleEmployeeAssignmentOnProject("project-1", "employee-1", true, {} as never).projects, projects);
  assert.deepEqual(service.publishProjectFormVersion("project-1", [], {}, {} as never).projects, projects);
  assert.deepEqual(service.createFormTemplate({ name: "Form", fields: [] }, {} as never).templates, templates);
  assert.deepEqual(service.updateFormTemplate("template-1", { name: "Form 2", fields: [] }, {} as never).templates, templates);
  assert.equal(calls.length, 17);
});
