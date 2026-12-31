import assert from "node:assert/strict";
import test from "node:test";
import { createLeaveService } from "../src/services/leaveService";

test("leave service delegates scoped reads and leave commands to its adapter", () => {
  const actor = { id: "manager-1" };
  const leaves = [{ id: "leave-1" }];
  const employees = [{ id: "employee-1" }];
  const calls: string[] = [];
  const adapter = {
    canUserManageLeaves(value: unknown) { calls.push("canManage"); return value === actor; },
    getLeavesForManagement(value: unknown) { calls.push("managementRead"); return { leaves, error: undefined }; },
    getMyLeaves(value: string) { calls.push(`myLeaves:${value}`); return leaves as never; },
    getManageableEmployeesForLeaves(value: unknown) { calls.push("manageableEmployees"); return employees as never; },
    createLeave(input: unknown, value: unknown) { calls.push("create"); return { leaves, created: { id: "new" }, error: undefined }; },
    updateLeave(id: string, patch: unknown, value: unknown) { calls.push(`update:${id}`); return { leaves, updated: { id }, error: undefined }; },
    updateLeaveStatus(id: string, status: unknown, value: unknown) { calls.push(`status:${id}`); return { leaves, updated: { id }, error: undefined }; },
  };
  const service = createLeaveService(adapter as never);

  assert.equal(service.canUserManageLeaves(actor as never), true);
  assert.deepEqual(service.getLeavesForManagement(actor as never).leaves, leaves);
  assert.deepEqual(service.getMyLeaves("employee-1"), leaves);
  assert.deepEqual(service.getManageableEmployeesForLeaves(actor as never), employees);
  assert.equal(service.createLeave({} as never, actor as never).created?.id, "new");
  assert.equal(service.updateLeave("leave-1", {} as never, actor as never).updated?.id, "leave-1");
  assert.equal(service.updateLeaveStatus("leave-1", "approved" as never, actor as never).updated?.id, "leave-1");
  assert.deepEqual(calls, [
    "canManage", "managementRead", "myLeaves:employee-1",
    "manageableEmployees", "create", "update:leave-1", "status:leave-1",
  ]);
});
