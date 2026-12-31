import { storageService } from './storageService';

/**
 * Quality-control application boundary.
 * The local adapter remains active until server-side project scoping,
 * record authorization and activity synchronization are equivalent.
 */
type QualityControlAdapter = Pick<
  typeof storageService,
  'getQualityControlsForUser' | 'evaluateQualityControl' | 'getQualityControlProjectsForUser'
>;

export function createQualityControlService(adapter: QualityControlAdapter) {
  return {
    getForUser: (actor: Parameters<typeof adapter.getQualityControlsForUser>[0]) =>
      adapter.getQualityControlsForUser(actor),
    evaluate: (
      id: Parameters<typeof adapter.evaluateQualityControl>[0],
      payload: Parameters<typeof adapter.evaluateQualityControl>[1],
      actor: Parameters<typeof adapter.evaluateQualityControl>[2]
    ) => adapter.evaluateQualityControl(id, payload, actor),
    getProjectsForUser: (
      actor: Parameters<typeof adapter.getQualityControlProjectsForUser>[0]
    ) => adapter.getQualityControlProjectsForUser(actor),
  };
}

export const qualityControlService = createQualityControlService(storageService);
