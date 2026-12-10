import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export type DB = Database.Database;

// Each entry runs once, in order. Never edit an entry that has shipped: add a new one.
// All times are stored as Unix milliseconds.
const migrations: string[] = [
  `
  CREATE TABLE events (
    id          INTEGER PRIMARY KEY,
    type        TEXT NOT NULL,              -- call | note | reminder | approval | claude_result | system
    project     TEXT,
    created_at  INTEGER NOT NULL,
    summary     TEXT NOT NULL,
    payload     TEXT,                       -- JSON
    audio_path  TEXT
  );
  CREATE INDEX events_created ON events (created_at DESC);

  CREATE TABLE schedule_items (
    id               INTEGER PRIMARY KEY,
    title            TEXT NOT NULL,
    start_at         INTEGER NOT NULL,
    end_at           INTEGER,
    importance       TEXT NOT NULL DEFAULT 'normal',   -- normal | important
    recurrence_rule  TEXT,
    status           TEXT NOT NULL DEFAULT 'planned',  -- planned | done | dropped | moved
    created_at       INTEGER NOT NULL
  );
  CREATE INDEX schedule_start ON schedule_items (start_at);

  CREATE TABLE jobs (
    id            INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL,            -- alarm | reminder | plan_call | retry | nag | test_call | callback
    run_at        INTEGER NOT NULL,
    attempts      INTEGER NOT NULL DEFAULT 0,
    max_attempts  INTEGER NOT NULL DEFAULT 1,
    state         TEXT NOT NULL DEFAULT 'pending',  -- pending | running | done | failed | cancelled
    ref_id        INTEGER,
    payload       TEXT NOT NULL DEFAULT '{}',       -- JSON
    last_error    TEXT,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );
  CREATE INDEX jobs_due ON jobs (state, run_at);

  CREATE TABLE notes (
    id          INTEGER PRIMARY KEY,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL DEFAULT '',
    transcript  TEXT,
    project     TEXT,
    source      TEXT NOT NULL,              -- call | app
    created_at  INTEGER NOT NULL
  );

  CREATE TABLE questions (
    id            INTEGER PRIMARY KEY,
    session_id    TEXT,
    project       TEXT,
    text          TEXT NOT NULL,
    options       TEXT,                     -- JSON array
    risk          TEXT NOT NULL,            -- low | medium | high
    state         TEXT NOT NULL DEFAULT 'pending',
    answer        TEXT,
    answered_via  TEXT,                     -- voice | keypad | app
    created_at    INTEGER NOT NULL,
    answered_at   INTEGER
  );

  CREATE TABLE sessions (
    id            TEXT PRIMARY KEY,
    project_path  TEXT NOT NULL,
    started_by    TEXT NOT NULL,            -- phone | desk
    status        TEXT NOT NULL,
    last_summary  TEXT,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );

  CREATE TABLE settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL                    -- JSON
  );
  `,
  // 2: Claude bridge. Questions also hold permission requests; sessions track activity.
  `
  ALTER TABLE questions ADD COLUMN kind TEXT NOT NULL DEFAULT 'question';  -- question | permission
  ALTER TABLE questions ADD COLUMN detail TEXT;                            -- JSON, e.g. tool name and input
  ALTER TABLE questions ADD COLUMN delivered_at INTEGER;                   -- answer handed back to Claude
  CREATE INDEX questions_state ON questions (state, created_at);
  ALTER TABLE sessions ADD COLUMN last_message TEXT;
  ALTER TABLE sessions ADD COLUMN last_activity INTEGER;
  `,
  // 3: tasks you give by phone, waiting for the Claude Code session open in that folder.
  `
  CREATE TABLE terminal_tasks (
    id            INTEGER PRIMARY KEY,
    project       TEXT NOT NULL,            -- the folder
    session_id    TEXT,                     -- the session the task follows on from, if any
    task          TEXT NOT NULL,
    state         TEXT NOT NULL DEFAULT 'queued',  -- queued | delivered | moved | expired
    created_at    INTEGER NOT NULL,
    delivered_at  INTEGER
  );
  CREATE INDEX terminal_tasks_queue ON terminal_tasks (project, state);
  `,
];

export function openDb(file: string): DB {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let version = current; version < migrations.length; version++) {
    db.transaction(() => {
      db.exec(migrations[version]);
      db.pragma(`user_version = ${version + 1}`);
    })();
  }
}
