import { storageService } from './storageService';

/**
 * Leave-management application boundary.
 * The local adapter remains active until the server adapter reproduces the
 * same actor scoping, validation, sorting and audit semantics.
 */
type LeaveAdapter = Pick<
  typeof storageService,
  | 'canUserManageLeaves'
  | 'getLeavesForManagement'
  | 'getMyLeaves'
  | 'getManageableEmployeesForLeaves'
  | 'createLeave'
  | 'updateLeave'
  | 'updateLeaveStatus'
>;

export function createLeaveService(adapter: LeaveAdapter) {
  return {
    canUserManageLeaves: (actor: Parameters<typeof adapter.canUserManageLeaves>[0]) =>
      adapter.canUserManageLeaves(actor),
    getLeavesForManagement: (actor: Parameters<typeof adapter.getLeavesForManagement>[0]) =>
      adapter.getLeavesForManagement(actor),
    getMyLeaves: (userId: Parameters<typeof adapter.getMyLeaves>[0]) =>
      adapter.getMyLeaves(userId),
    getManageableEmployeesForLeaves: (
      actor: Parameters<typeof adapter.getManageableEmployeesForLeaves>[0]
    ) => adapter.getManageableEmployeesForLeaves(actor),
    createLeave: (
      input: Parameters<typeof adapter.createLeave>[0],
      actor: Parameters<typeof adapter.createLeave>[1]
    ) => adapter.createLeave(input, actor),
    updateLeave: (
      leaveId: Parameters<typeof adapter.updateLeave>[0],
      patch: Parameters<typeof adapter.updateLeave>[1],
      actor: Parameters<typeof adapter.updateLeave>[2]
    ) => adapter.updateLeave(leaveId, patch, actor),
    updateLeaveStatus: (
      leaveId: Parameters<typeof adapter.updateLeaveStatus>[0],
      status: Parameters<typeof adapter.updateLeaveStatus>[1],
      actor: Parameters<typeof adapter.updateLeaveStatus>[2]
    ) => adapter.updateLeaveStatus(leaveId, status, actor),
  };
}

export const leaveService = createLeaveService(storageService);
