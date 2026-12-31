-- Durable import job metadata and idempotent chunk receipts.
-- The backup itself is never persisted by this migration.
-- The browser retains the source file and can resend only chunks not yet acknowledged.

ALTER TABLE migration_batches ADD COLUMN source_digest TEXT;
-- A rolled-back import may be retried from the same unchanged backup.
-- Keep the digest unique while a batch is active, failed, or completed.
CREATE UNIQUE INDEX IF NOT EXISTS migration_batches_source_digest_uq
  ON migration_batches(source_digest)
  WHERE source_digest IS NOT NULL AND status <> 'rolled_back';

CREATE TABLE IF NOT EXISTS migration_import_state (
  batch_id TEXT PRIMARY KEY REFERENCES migration_batches(id) ON DELETE CASCADE,
  source_digest TEXT NOT NULL CHECK (length(source_digest) = 64),
  manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
  user_mapping_json TEXT NOT NULL CHECK (json_valid(user_mapping_json)),
  primary_admin_source_id TEXT NOT NULL,
  primary_admin_target_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS migration_import_chunks (
  batch_id TEXT NOT NULL REFERENCES migration_batches(id) ON DELETE CASCADE,
  chunk_key TEXT NOT NULL,
  received_digest TEXT NOT NULL CHECK (length(received_digest) = 64),
  record_count INTEGER NOT NULL CHECK (record_count >= 0),
  imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (batch_id, chunk_key)
);

CREATE INDEX IF NOT EXISTS migration_import_chunks_batch_idx
  ON migration_import_chunks(batch_id, imported_at);
