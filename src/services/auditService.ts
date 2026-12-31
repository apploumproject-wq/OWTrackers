import { storageService } from './storageService';

/**
 * Audit-log read boundary for application screens.
 * The local adapter remains active until server audit reads are mapped into
 * the same domain records and access scope.
 */
type LocalAuditAdapter = Pick<typeof storageService, 'getAuditLogs'>;

export function createAuditService(adapter: LocalAuditAdapter) {
  return {
    getLogs() {
      return adapter.getAuditLogs();
    },
  };
}

export const auditService = createAuditService(storageService);
