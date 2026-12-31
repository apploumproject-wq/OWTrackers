import { storageService } from './storageService';

/** Application boundary for employee outing authorization requests. */
type OutingAdapter = Pick<typeof storageService, 'getOutingRequests' | 'reviewOutingRequest'>;

export function createOutingService(adapter: OutingAdapter) {
  return {
    getRequests: () => adapter.getOutingRequests(),
    review: (
      requestId: Parameters<typeof adapter.reviewOutingRequest>[0],
      decision: Parameters<typeof adapter.reviewOutingRequest>[1],
      reviewer: Parameters<typeof adapter.reviewOutingRequest>[2]
    ) => adapter.reviewOutingRequest(requestId, decision, reviewer),
  };
}

export const outingService = createOutingService(storageService);
