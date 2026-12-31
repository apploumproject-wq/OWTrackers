import { storageService } from './storageService';

/** Application boundary for manager review of employee correction requests. */
type CorrectionRequestAdapter = Pick<typeof storageService,
  'getCorrectionRequests' | 'reviewCorrectionRequest'
>;

export function createCorrectionRequestService(adapter: CorrectionRequestAdapter) {
  return {
    getRequests: () => adapter.getCorrectionRequests(),
    review: (...args: Parameters<typeof adapter.reviewCorrectionRequest>) =>
      adapter.reviewCorrectionRequest(...args),
  };
}

export const correctionRequestService = createCorrectionRequestService(storageService);
