-- Durable idempotency receipts for global data mutation requests.
-- The request payload is never stored; only its digest and safe response are retained.
CREATE TABLE IF NOT EXISTS data_mutation_receipts (
  operation_id TEXT PRIMARY KEY CHECK (length(operation_id) BETWEEN 16 AND 128),
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  response_json TEXT NOT NULL CHECK (json_valid(response_json)),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS data_mutation_receipts_actor_created_idx
  ON data_mutation_receipts(actor_user_id, created_at);
