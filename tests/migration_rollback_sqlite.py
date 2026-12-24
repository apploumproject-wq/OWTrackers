from pathlib import Path
import json
import re
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / "cloudflare/worker/migration-import-rollback.ts").read_text(encoding="utf-8")

template_queries = re.findall(r"db\.prepare\(\s*`([\s\S]*?)`,?\s*\)\.bind\(", SOURCE)
assert len(template_queries) >= 5, f"expected 5 rollback SQL templates, found {len(template_queries)}"
assertion_sql, app_delete_sql, planning_delete_sql, permissions_delete_sql, users_delete_sql = [
    query.strip() for query in template_queries[:5]
]

update_match = re.search(
    r'db\.prepare\(\s*"(UPDATE migration_batches SET status = \'rolled_back\'[^"]*)"\s*\)\.bind\(',
    SOURCE,
)
audit_match = re.search(
    r'db\.prepare\(\s*"(INSERT INTO audit_logs \(id, actor_user_id, action, target_type, target_id, after_json, created_at\)[^"]*)"\s*\)\.bind\(',
    SOURCE,
)
assert update_match and audit_match, "rollback status/audit SQL not found"
update_sql = update_match.group(1)
audit_sql = audit_match.group(1)

SCHEMA = """
CREATE TABLE migration_batches(
  id TEXT PRIMARY KEY, source_label TEXT, started_by TEXT, status TEXT,
  summary_json TEXT, created_at TEXT, completed_at TEXT, source_digest TEXT
);
CREATE TABLE migration_import_chunks(
  batch_id TEXT, chunk_key TEXT, received_digest TEXT, record_count INTEGER, imported_at TEXT,
  PRIMARY KEY(batch_id, chunk_key)
);
CREATE TABLE app_records(
  collection TEXT, record_id TEXT, owner_user_id TEXT, payload TEXT,
  created_at TEXT, updated_at TEXT, updated_by TEXT, PRIMARY KEY(collection, record_id)
);
CREATE TABLE users(
  id TEXT PRIMARY KEY, username TEXT, username_normalized TEXT, matricule TEXT,
  matricule_normalized TEXT, email TEXT, email_normalized TEXT, full_name TEXT,
  role TEXT, account_status TEXT, is_primary_admin INTEGER, password_hash TEXT,
  profile_json TEXT, created_at TEXT, updated_at TEXT
);
CREATE TABLE supervisor_permissions(permission TEXT PRIMARY KEY, enabled INTEGER, updated_at TEXT, updated_by TEXT);
CREATE TABLE planning_access(user_id TEXT PRIMARY KEY, enabled INTEGER, updated_at TEXT, updated_by TEXT);
CREATE TABLE audit_logs(
  id TEXT PRIMARY KEY, actor_user_id TEXT, action TEXT, target_type TEXT, target_id TEXT,
  before_json TEXT, after_json TEXT, reason TEXT, created_at TEXT
);
"""

BATCH_ID = "batch-1"
ACTOR_ID = "admin-1"
IMPORTED_AT = "2026-12-24T10:00:00.000Z"
ROLLED_BACK_AT = "2026-12-24T11:00:00.000Z"
DIGEST = "a" * 64


def new_db():
    db = sqlite3.connect(":memory:")
    db.executescript(SCHEMA)
    db.execute(
        "INSERT INTO migration_batches VALUES(?,?,?,?,?,?,?,?)",
        (BATCH_ID, "backup.json", ACTOR_ID, "completed", "{}", "2026-12-24T09:00:00.000Z", IMPORTED_AT, DIGEST),
    )
    return db


def assertion_params(receipts_json, app_json, app_count, users_json="[]", users_count=0):
    return (
        BATCH_ID, receipts_json, receipts_json, app_json, ACTOR_ID, app_count,
        users_json, users_count, "[]", ACTOR_ID, 0, "[]", ACTOR_ID, 0,
        users_json, users_json, app_json, ACTOR_ID,
        users_json, users_json, users_json,
        users_json, app_json, ACTOR_ID, users_json, users_json,
    )


def apply_rollback(db, receipts_json, app_json, app_count, users_json="[]", users_count=0):
    db.commit()
    params = assertion_params(receipts_json, app_json, app_count, users_json, users_count)
    assert assertion_sql.count("?") == len(params), "rollback assertion bind count changed"
    db.execute("BEGIN")
    db.execute(assertion_sql, params)
    db.execute(app_delete_sql, (BATCH_ID, app_json, ACTOR_ID))
    db.execute(planning_delete_sql, (BATCH_ID, "[]", ACTOR_ID))
    db.execute(permissions_delete_sql, (BATCH_ID, "[]", ACTOR_ID))
    db.execute(users_delete_sql, (BATCH_ID, users_json))
    db.execute(update_sql, (BATCH_ID,))
    after = json.dumps({"status": "rolled_back", "receiptCount": json.loads(receipts_json).__len__(), "recordCount": app_count + users_count})
    db.execute(
        audit_sql,
        ("aud_batch-1", ACTOR_ID, BATCH_ID, after, ROLLED_BACK_AT, BATCH_ID, BATCH_ID),
    )
    db.commit()


def test_valid_app_record_rollback():
    db = new_db()
    chunk_key = "app_records:companies:0"
    payload = {"id": "company-1", "name": "Company"}
    payload_json = json.dumps(payload, separators=(",", ":"))
    db.execute(
        "INSERT INTO migration_import_chunks VALUES(?,?,?,?,?)",
        (BATCH_ID, chunk_key, DIGEST, 1, IMPORTED_AT),
    )
    db.execute(
        "INSERT INTO app_records VALUES(?,?,?,?,?,?,?)",
        ("companies", "company-1", None, payload_json, IMPORTED_AT, IMPORTED_AT, ACTOR_ID),
    )
    receipts_json = json.dumps([{
        "chunkKey": chunk_key, "receivedDigest": DIGEST, "recordCount": 1, "importedAt": IMPORTED_AT,
    }])
    app_json = json.dumps([{
        "collection": "companies", "record_id": "company-1", "owner_user_id": None,
        "payload_json": payload_json, "imported_at": IMPORTED_AT,
    }])
    apply_rollback(db, receipts_json, app_json, 1)
    assert db.execute("SELECT COUNT(*) FROM app_records").fetchone()[0] == 0
    assert db.execute("SELECT status FROM migration_batches WHERE id=?", (BATCH_ID,)).fetchone()[0] == "rolled_back"
    assert db.execute("SELECT COUNT(*) FROM audit_logs WHERE action='migration.rollback'").fetchone()[0] == 1


def test_changed_record_aborts_without_partial_deletion():
    db = new_db()
    chunk_key = "app_records:companies:0"
    original_payload = json.dumps({"id": "company-1", "name": "Company"}, separators=(",", ":"))
    db.execute(
        "INSERT INTO migration_import_chunks VALUES(?,?,?,?,?)",
        (BATCH_ID, chunk_key, DIGEST, 1, IMPORTED_AT),
    )
    db.execute(
        "INSERT INTO app_records VALUES(?,?,?,?,?,?,?)",
        ("companies", "company-1", None, original_payload, IMPORTED_AT, IMPORTED_AT, ACTOR_ID),
    )
    receipts_json = json.dumps([{
        "chunkKey": chunk_key, "receivedDigest": DIGEST, "recordCount": 1, "importedAt": IMPORTED_AT,
    }])
    app_json = json.dumps([{
        "collection": "companies", "record_id": "company-1", "owner_user_id": None,
        "payload_json": original_payload, "imported_at": IMPORTED_AT,
    }])
    db.execute("UPDATE app_records SET payload=? WHERE record_id='company-1'", (json.dumps({"id": "company-1", "name": "Changed"}),))
    db.commit()
    db.execute("BEGIN")
    try:
        db.execute(assertion_sql, assertion_params(receipts_json, app_json, 1))
        raise AssertionError("changed row unexpectedly passed rollback assertion")
    except sqlite3.IntegrityError as error:
        assert "migration_batches.id" in str(error)
        db.rollback()
    assert db.execute("SELECT COUNT(*) FROM app_records").fetchone()[0] == 1
    assert db.execute("SELECT status FROM migration_batches WHERE id=?", (BATCH_ID,)).fetchone()[0] == "completed"


def test_surviving_reference_to_imported_user_aborts_rollback():
    db = new_db()
    user_id = "new-user-1"
    chunk_key = "users:users:0"
    user = {
        "id": user_id, "username": "new.user", "username_normalized": "new.user",
        "matricule": None, "matricule_normalized": None, "email": None, "email_normalized": None,
        "full_name": "New User", "role": "employee", "account_status": "actif",
        "password_hash": "a" * 32 + "$" + "b" * 64, "profile_json": "{}",
        "imported_at": IMPORTED_AT,
    }
    db.execute(
        "INSERT INTO migration_import_chunks VALUES(?,?,?,?,?)",
        (BATCH_ID, chunk_key, DIGEST, 1, IMPORTED_AT),
    )
    db.execute(
        "INSERT INTO users VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (user_id, user["username"], user["username_normalized"], None, None, None, None,
         user["full_name"], user["role"], user["account_status"], 0, user["password_hash"],
         user["profile_json"], IMPORTED_AT, IMPORTED_AT),
    )
    # A later business row refers to the imported user inside its JSON payload.
    db.execute(
        "INSERT INTO app_records VALUES(?,?,?,?,?,?,?)",
        ("activities", "later-activity", None, json.dumps({"id": "later-activity", "supervisorId": user_id}),
         IMPORTED_AT, IMPORTED_AT, ACTOR_ID),
    )
    receipts_json = json.dumps([{
        "chunkKey": chunk_key, "receivedDigest": DIGEST, "recordCount": 1, "importedAt": IMPORTED_AT,
    }])
    users_json = json.dumps([user])
    db.commit()
    db.execute("BEGIN")
    try:
        db.execute(assertion_sql, assertion_params(receipts_json, "[]", 0, users_json, 1))
        raise AssertionError("surviving user reference unexpectedly passed rollback assertion")
    except sqlite3.IntegrityError as error:
        assert "migration_batches.id" in str(error)
        db.rollback()
    assert db.execute("SELECT COUNT(*) FROM users WHERE id=?", (user_id,)).fetchone()[0] == 1
    assert db.execute("SELECT COUNT(*) FROM app_records WHERE record_id='later-activity'").fetchone()[0] == 1
    assert db.execute("SELECT status FROM migration_batches WHERE id=?", (BATCH_ID,)).fetchone()[0] == "completed"


if __name__ == "__main__":
    test_valid_app_record_rollback()
    test_changed_record_aborts_without_partial_deletion()
    test_surviving_reference_to_imported_user_aborts_rollback()
    print("Migration rollback SQLite SQL checks passed.")
