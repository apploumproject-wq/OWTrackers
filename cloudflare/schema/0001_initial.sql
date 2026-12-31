-- OWTrackers Cloudflare D1 baseline.
-- The existing localStorage data is NOT deleted by this migration.
-- Complex domain records are initially stored as validated JSON payloads so
-- existing TypeScript models can be migrated without dropping fields.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS system_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT,
  username_normalized TEXT,
  matricule TEXT,
  matricule_normalized TEXT,
  email TEXT,
  email_normalized TEXT,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'supervisor', 'employee')),
  account_status TEXT NOT NULL CHECK (account_status IN ('actif', 'desactive', 'archive')),
  is_primary_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_primary_admin IN (0, 1)),
  password_hash TEXT NOT NULL,
  profile_json TEXT NOT NULL CHECK (json_valid(profile_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS users_username_normalized_uq
  ON users(username_normalized) WHERE username_normalized IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_matricule_normalized_uq
  ON users(matricule_normalized) WHERE matricule_normalized IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_email_normalized_uq
  ON users(email_normalized) WHERE email_normalized IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_role_status_idx ON users(role, account_status);
CREATE UNIQUE INDEX IF NOT EXISTS users_single_primary_admin_uq
  ON users(is_primary_admin) WHERE is_primary_admin = 1;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user_expiry_idx ON sessions(user_id, expires_at);

-- Initial compatibility store for all OWTrackers domain collections.
-- Collection names are controlled by the Worker, never arbitrary SQL input.
CREATE TABLE IF NOT EXISTS app_records (
  collection TEXT NOT NULL,
  record_id TEXT NOT NULL,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (collection, record_id)
);
CREATE INDEX IF NOT EXISTS app_records_collection_updated_idx
  ON app_records(collection, updated_at);
CREATE INDEX IF NOT EXISTS app_records_owner_collection_idx
  ON app_records(owner_user_id, collection);

CREATE TABLE IF NOT EXISTS migration_batches (
  id TEXT PRIMARY KEY,
  source_label TEXT NOT NULL,
  started_by TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('preview', 'running', 'completed', 'failed', 'rolled_back')),
  summary_json TEXT NOT NULL CHECK (json_valid(summary_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT
);
