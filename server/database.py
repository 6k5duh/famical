"""SQLite connections and ordered NAS schema migrations."""

import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path

from flask import current_app


@contextmanager
def db():
    path = Path(current_app.config["DATA_DIR"]) / "calendar.db"
    with closing(sqlite3.connect(path, timeout=20)) as connection, connection:
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        yield connection


def next_event_id(connection):
    return connection.execute("INSERT INTO event_ids DEFAULT VALUES").lastrowid


def _calendar_tables(connection):
    connection.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
            password TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0
        )
    """)
    connection.execute("""
        CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY, title TEXT NOT NULL, day TEXT NOT NULL,
            clock TEXT NOT NULL, note TEXT NOT NULL, owner INTEGER NOT NULL REFERENCES users(id)
        )
    """)

    # Releases predating user_version can have any of the earlier event columns.
    event_columns = {r["name"] for r in connection.execute("PRAGMA table_info(events)")}
    for column, definition in (
        ("calendar_type", "TEXT NOT NULL DEFAULT 'solar'"),
        ("annual", "INTEGER NOT NULL DEFAULT 0"),
        ("leap", "INTEGER NOT NULL DEFAULT 0"),
        ("end_day", "TEXT NOT NULL DEFAULT ''"),
        ("visibility", "TEXT NOT NULL DEFAULT 'shared'"),
        ("color", "TEXT NOT NULL DEFAULT 'sage'"),
    ):
        if column not in event_columns:
            connection.execute(f"ALTER TABLE events ADD COLUMN {column} {definition}")
    connection.execute("UPDATE events SET end_day=day WHERE end_day=''")

    user_columns = {r["name"] for r in connection.execute("PRAGMA table_info(users)")}
    if "shift_team" not in user_columns:
        connection.execute(
            "ALTER TABLE users ADD COLUMN shift_team TEXT NOT NULL DEFAULT 'A'"
        )
    if "shift_on" not in user_columns:
        connection.execute(
            "ALTER TABLE users ADD COLUMN shift_on INTEGER NOT NULL DEFAULT 1"
        )

    add_category = """
        ALTER TABLE events ADD COLUMN category TEXT NOT NULL DEFAULT 'family'
        CHECK(category IN ('family','work','personal') AND
              (category != 'personal' OR visibility='private'))
    """
    if "category" not in event_columns:
        connection.execute(add_category)
    else:
        schema = connection.execute(
            "SELECT sql FROM sqlite_schema WHERE type='table' AND name='events'"
        ).fetchone()["sql"]
        if "'personal'" not in schema:
            # Preserve event IDs and the foreign keys used by linked devices.
            connection.execute(
                "ALTER TABLE events RENAME COLUMN category TO previous_category"
            )
            connection.execute(add_category)
            connection.execute("UPDATE events SET category=previous_category")
            connection.execute("ALTER TABLE events DROP COLUMN previous_category")
    if "sync_readonly" not in event_columns:
        connection.execute(
            "ALTER TABLE events ADD COLUMN sync_readonly INTEGER NOT NULL DEFAULT 0"
        )

    connection.execute(
        "CREATE TABLE IF NOT EXISTS event_ids(id INTEGER PRIMARY KEY AUTOINCREMENT)"
    )
    connection.execute(
        "INSERT OR IGNORE INTO event_ids(id) SELECT MAX(id) FROM events HAVING MAX(id)>0"
    )


def _sync_tables(connection):
    connection.execute("""
        CREATE TABLE IF NOT EXISTS calendar_connections (
            owner INTEGER PRIMARY KEY REFERENCES users(id), connection TEXT NOT NULL,
            label TEXT NOT NULL, visibility TEXT NOT NULL
        )
    """)
    connection.execute("""
        CREATE TABLE IF NOT EXISTS calendar_links (
            owner INTEGER NOT NULL REFERENCES users(id), connection TEXT NOT NULL,
            external_key TEXT NOT NULL, event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
            mode TEXT NOT NULL, projection_day TEXT NOT NULL DEFAULT '',
            native_hash TEXT NOT NULL, server_revision TEXT NOT NULL,
            PRIMARY KEY(owner,connection,external_key)
        )
    """)
    connection.execute("""
        CREATE TABLE IF NOT EXISTS native_receipts (
            owner INTEGER NOT NULL REFERENCES users(id), operation TEXT NOT NULL,
            digest TEXT NOT NULL, event_id INTEGER, PRIMARY KEY(owner,operation)
        )
    """)
    connection.execute("""
        CREATE TABLE IF NOT EXISTS native_creations (
            owner INTEGER NOT NULL REFERENCES users(id), creation_key TEXT NOT NULL,
            event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
            PRIMARY KEY(owner,creation_key)
        )
    """)


def _adopt_unversioned_schema(connection):
    _calendar_tables(connection)
    _sync_tables(connection)
    connection.execute("""
        CREATE TABLE IF NOT EXISTS login_attempts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, ip TEXT NOT NULL, username TEXT, started REAL NOT NULL
        )
    """)
    connection.execute(
        "CREATE INDEX IF NOT EXISTS login_attempts_ip ON login_attempts(ip, started)"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS login_attempts_age ON login_attempts(started)"
    )
    # Old username-only throttling records have no source IP.
    connection.execute("DROP TABLE IF EXISTS attempts")
    connection.execute("""
        CREATE TABLE IF NOT EXISTS device_sessions (
            digest TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL
        )
    """)
    connection.execute(
        "CREATE INDEX IF NOT EXISTS device_sessions_expiry ON device_sessions(expires_at)"
    )


# First versioned release adopts both empty and previously unnumbered databases.
# Append future migrations in order; entries already shipped must retain their meaning.
MIGRATIONS = (_adopt_unversioned_schema,)
SCHEMA_VERSION = len(MIGRATIONS)


def migrate():
    with db() as connection:
        # Re-read the version under the write lock: another worker may have just migrated it.
        connection.execute("BEGIN IMMEDIATE")
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if not 0 <= version <= SCHEMA_VERSION:
            raise RuntimeError(
                f"Unsupported calendar.db user_version {version}; "
                f"this server supports schema versions 0 through {SCHEMA_VERSION}."
            )

        # execute() keeps DDL, data backfills and the version stamp in one transaction.
        for index in range(version, SCHEMA_VERSION):
            MIGRATIONS[index](connection)
            connection.execute(f"PRAGMA user_version = {index + 1}")
