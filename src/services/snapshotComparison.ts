/**
 * Safe local/Cloudflare snapshot comparison.
 *
 * This module is pure: it does not read storage, call the network, log records,
 * or write data. Callers must provide snapshots from the same account scope.
 */
export interface CloudflareBootstrapSnapshot {
  schemaVersion: number;
  data: Record<string, unknown[]>;
}

export interface SnapshotComparisonInput {
  local: Record<string, unknown[] | undefined>;
  remote: Record<string, unknown[] | undefined>;
  collections?: string[];
}

export interface CollectionComparison {
  collection: string;
  status: "matched" | "different" | "incomplete";
  localCount: number | null;
  remoteCount: number | null;
  missingRemoteIds: string[];
  missingLocalIds: string[];
  mismatchedIds: string[];
  duplicateLocalIds: string[];
  duplicateRemoteIds: string[];
  unkeyedLocalCount: number;
  unkeyedRemoteCount: number;
}

export interface SnapshotComparison {
  status: "matched" | "different" | "incomplete";
  collections: CollectionComparison[];
  totals: {
    compared: number;
    matched: number;
    different: number;
    incomplete: number;
  };
}

const DEFAULT_COLLECTIONS = [
  "admin_config", "schedules", "outing_requests", "companies", "tasks",
  "company_task_map", "teams", "reference_times", "objectives",
  "quality_criteria", "quality_records", "correction_requests",
  "legacy_audit_logs", "projects", "form_templates", "leaves",
  "planning_manual_rows", "planning_day_counts", "shift_states", "activities",
] as const;

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record).sort().map((key) => [key, stableValue(record[key])]),
    );
  }
  return value;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

function indexRows(rows: unknown[]): {
  byId: Map<string, unknown>;
  duplicates: string[];
  unkeyed: number;
} {
  const byId = new Map<string, unknown>();
  const duplicates = new Set<string>();
  let unkeyed = 0;

  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row) ||
        typeof (row as Record<string, unknown>).id !== "string" ||
        !(row as Record<string, unknown>).id) {
      unkeyed += 1;
      continue;
    }
    const id = (row as Record<string, unknown>).id as string;
    if (byId.has(id)) {
      duplicates.add(id);
      continue;
    }
    byId.set(id, row);
  }

  return { byId, duplicates: [...duplicates].sort(), unkeyed };
}

/**
 * Compare stable record IDs and content without returning record payloads.
 * Missing collection arrays are reported as incomplete, never silently treated
 * as empty. Duplicate IDs are reported and excluded from content comparison.
 */
export function compareSnapshots(input: SnapshotComparisonInput): SnapshotComparison {
  const names = [...new Set(input.collections ?? DEFAULT_COLLECTIONS)].sort();
  const collections = names.map((collection): CollectionComparison => {
    const localRows = input.local[collection];
    const remoteRows = input.remote[collection];
    const complete = Array.isArray(localRows) && Array.isArray(remoteRows);
    const local = indexRows(Array.isArray(localRows) ? localRows : []);
    const remote = indexRows(Array.isArray(remoteRows) ? remoteRows : []);

    const missingRemoteIds = [...local.byId.keys()]
      .filter((id) => !remote.byId.has(id)).sort();
    const missingLocalIds = [...remote.byId.keys()]
      .filter((id) => !local.byId.has(id)).sort();
    const mismatchedIds = [...local.byId.keys()]
      .filter((id) => remote.byId.has(id) &&
        stableStringify(local.byId.get(id)) !== stableStringify(remote.byId.get(id)))
      .sort();

    const hasDifferences = missingRemoteIds.length > 0 || missingLocalIds.length > 0 ||
      mismatchedIds.length > 0 || local.duplicates.length > 0 ||
      remote.duplicates.length > 0 || local.unkeyed > 0 || remote.unkeyed > 0;

    return {
      collection,
      status: !complete ? "incomplete" : hasDifferences ? "different" : "matched",
      localCount: Array.isArray(localRows) ? localRows.length : null,
      remoteCount: Array.isArray(remoteRows) ? remoteRows.length : null,
      missingRemoteIds,
      missingLocalIds,
      mismatchedIds,
      duplicateLocalIds: local.duplicates,
      duplicateRemoteIds: remote.duplicates,
      unkeyedLocalCount: local.unkeyed,
      unkeyedRemoteCount: remote.unkeyed,
    };
  });

  const totals = {
    compared: collections.length,
    matched: collections.filter((item) => item.status === "matched").length,
    different: collections.filter((item) => item.status === "different").length,
    incomplete: collections.filter((item) => item.status === "incomplete").length,
  };
  return {
    status: totals.incomplete > 0 ? "incomplete" :
      totals.different > 0 ? "different" : "matched",
    collections,
    totals,
  };
}

/**
 * Compare against the exact app-record collection map returned by the Worker.
 * Account/session metadata is deliberately excluded; this compares only the
 * collections represented by the local migration snapshot.
 */
export function compareLocalSnapshotToBootstrap(
  local: Record<string, unknown[] | undefined>,
  bootstrap: CloudflareBootstrapSnapshot,
): SnapshotComparison {
  if (bootstrap.schemaVersion !== 1 || !bootstrap.data || typeof bootstrap.data !== "object") {
    return compareSnapshots({ local: {}, remote: {}, collections: [...DEFAULT_COLLECTIONS] });
  }
  return compareSnapshots({
    local,
    remote: bootstrap.data,
    collections: [...DEFAULT_COLLECTIONS],
  });
}
