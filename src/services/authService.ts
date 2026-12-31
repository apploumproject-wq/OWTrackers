import type { AppUser } from '../core/types';
import { storageService } from './storageService';

/**
 * Authentication application boundary.
 *
 * The active adapter remains localStorage until the full server-side workspace
 * and authorization cutover is validated. UI components depend on this service
 * rather than the storage implementation directly.
 */
type LocalAuthAdapter = Pick<
  typeof storageService,
  | 'authenticateUser'
  | 'initializePrimaryAdmin'
  | 'getSessionUser'
  | 'setSessionUser'
  | 'isSystemInitialized'
  | 'hasAnyAdmin'
>;

export function createAuthService(adapter: LocalAuthAdapter) {
  return {
    authenticateUser(identifier: string, password: string) {
      return adapter.authenticateUser(identifier, password);
    },

    initializePrimaryAdmin(input: {
      username: string;
      fullName: string;
      email?: string;
      password: string;
    }) {
      return adapter.initializePrimaryAdmin(input);
    },

    getSessionUser(): AppUser | null {
      return adapter.getSessionUser();
    },

    setSessionUser(userId: string | null): void {
      adapter.setSessionUser(userId);
    },

    needsInitialSetup(): boolean {
      return !adapter.isSystemInitialized() || !adapter.hasAnyAdmin();
    },
  };
}

export const authService = createAuthService(storageService);
