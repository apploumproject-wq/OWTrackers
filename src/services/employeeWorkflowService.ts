import { storageService } from './storageService';

/**
 * Employee workflow application boundary.
 *
 * This adapter is intentionally local for now. A server implementation must
 * preserve the same command results and validation semantics before cutover.
 */
type LocalEmployeeWorkflowAdapter = Pick<
  typeof storageService,
  | 'transitionServiceStatus'
  | 'startTreatmentSession'
  | 'startPauseSession'
  | 'startOutingSession'
  | 'updateActiveTimerFields'
  | 'completeTimerSession'
  | 'createOutingRequest'
  | 'createCorrectionRequest'
  | 'syncPendingActivitiesForUser'
>;

export function createEmployeeWorkflowService(adapter: LocalEmployeeWorkflowAdapter) {
  return {
    transitionServiceStatus(userId: string, status: Parameters<typeof storageService.transitionServiceStatus>[1]) {
      return adapter.transitionServiceStatus(userId, status);
    },
    startTreatmentSession(userId: string, projectId?: string) {
      return adapter.startTreatmentSession(userId, projectId);
    },
    startPauseSession(userId: string, slot: Parameters<typeof storageService.startPauseSession>[1]) {
      return adapter.startPauseSession(userId, slot);
    },
    startOutingSession(
      userId: string,
      reason: Parameters<typeof storageService.startOutingSession>[1],
      authReq?: Parameters<typeof storageService.startOutingSession>[2]
    ) {
      return adapter.startOutingSession(userId, reason, authReq);
    },
    updateActiveTimerFields(
      userId: string,
      patch: Parameters<typeof storageService.updateActiveTimerFields>[1]
    ) {
      return adapter.updateActiveTimerFields(userId, patch);
    },
    completeTimerSession(
      userId: string,
      employee: Parameters<typeof storageService.completeTimerSession>[1]
    ) {
      return adapter.completeTimerSession(userId, employee);
    },
    createOutingRequest(input: Parameters<typeof storageService.createOutingRequest>[0]) {
      return adapter.createOutingRequest(input);
    },
    createCorrectionRequest(input: Parameters<typeof storageService.createCorrectionRequest>[0]) {
      return adapter.createCorrectionRequest(input);
    },
    syncPendingActivitiesForUser(userId: string) {
      return adapter.syncPendingActivitiesForUser(userId);
    },
  };
}

export const employeeWorkflowService = createEmployeeWorkflowService(storageService);
