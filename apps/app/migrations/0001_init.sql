-- Milestone 1 tables from DESIGN.md ("D1"). Times are milliseconds since the epoch.

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  -- Separate random ID used as the content hostname (see DESIGN.md "Viewing an artifact").
  content_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  title TEXT NOT NULL,
  format TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'unlisted', 'public')),
  -- No foreign key: the artifact row is written before its first version.
  current_version_id TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX artifacts_by_workspace ON artifacts (workspace_id, created_at);

CREATE TABLE versions (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts (id),
  -- For display: one more than the highest so far, even after a rollback.
  number INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (artifact_id, number)
);
