import type { LocalDataSnapshot } from "../services/localDataSnapshot";

export interface ServerCollectionEnvelope {
  data: Record<string, unknown[]>;
  counts: Record<string, number>;
}

export class InvalidServerSnapshotError extends Error {
  readonly code = "invalid_server_snapshot";

  constructor(message: string) {
    super(message);
    this.name = "InvalidServerSnapshotError";
  }
}

/**
 * Normalizes a server bootstrap into the same collection-keyed shape used by
 * the local snapshot reader. It deliberately does not rewrite business fields:
 * collection-specific migrations must be explicit and separately tested.
 */
export function normalizeServerCollections(
  envelope: ServerCollectionEnvelope,
  expectedCollections: readonly string[],
): LocalDataSnapshot {
  if (!envelope || !envelope.data || !envelope.counts ||
      typeof envelope.data !== "object" || typeof envelope.counts !== "object" ||
      Array.isArray(envelope.data) || Array.isArray(envelope.counts)) {
    throw new InvalidServerSnapshotError("Le format des collections serveur est invalide.");
  }

  const expected = [...new Set(expectedCollections)].sort();
  const dataKeys = Object.keys(envelope.data).sort();
  const countKeys = Object.keys(envelope.counts).sort();
  if (expected.length !== dataKeys.length ||
      expected.some((key, index) => key !== dataKeys[index]) ||
      expected.length !== countKeys.length ||
      expected.some((key, index) => key !== countKeys[index])) {
    throw new InvalidServerSnapshotError("Le serveur n’a pas fourni exactement les collections attendues.");
  }

  const normalized: LocalDataSnapshot = {};
  for (const collection of expected) {
    const rows = envelope.data[collection];
    const count = envelope.counts[collection];
    if (!Array.isArray(rows) || !Number.isSafeInteger(count) || count < 0 || count !== rows.length) {
      throw new InvalidServerSnapshotError(`La collection serveur "${collection}" est incomplète.`);
    }
    if (rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
      throw new InvalidServerSnapshotError(`La collection serveur "${collection}" contient un enregistrement invalide.`);
    }
    normalized[collection] = rows.map((row) => ({ ...(row as Record<string, unknown>) }));
  }
  return normalized;
}
