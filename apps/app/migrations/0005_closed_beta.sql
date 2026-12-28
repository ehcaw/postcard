-- Milestone 5, tickets 32 to 36: invites, quotas, reports, takedowns, and cleanup (DESIGN.md, "Closed beta").

-- The admin can invite people, see reports, and take artifacts down. Only set by hand.
ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1));
UPDATE users SET is_admin = 1 WHERE id = 'u0000000000000000001';

-- Addresses that may create, once someone signs in with them. Then the row is deleted.
CREATE TABLE invites (
  email TEXT PRIMARY KEY CHECK (email = lower(email)),
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at INTEGER NOT NULL
);

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts (id),
  -- Null if the person wasn't signed in.
  user_id TEXT REFERENCES users (id),
  reason TEXT NOT NULL,
  details TEXT,
  created_at INTEGER NOT NULL,
  -- When the admin took the artifact down, or dismissed the report.
  resolved_at INTEGER
);

CREATE INDEX reports_open ON reports (artifact_id) WHERE resolved_at IS NULL;
-- For counting today's reports.
CREATE INDEX reports_by_time ON reports (created_at);

ALTER TABLE artifacts ADD COLUMN taken_down_at INTEGER;
-- Shown to the creator.
ALTER TABLE artifacts ADD COLUMN takedown_reason TEXT;
-- When the files of a deleted artifact were erased. The row stays, so that its names are never used again.
ALTER TABLE artifacts ADD COLUMN purged_at INTEGER;

CREATE INDEX artifacts_to_purge ON artifacts (deleted_at) WHERE deleted_at IS NOT NULL AND purged_at IS NULL;
CREATE INDEX artifacts_taken_down ON artifacts (taken_down_at) WHERE taken_down_at IS NOT NULL;

-- Bytes that this version added to R2. Null for versions from before this migration, which count as 0.
ALTER TABLE versions ADD COLUMN bytes INTEGER;

-- For each account's daily limit and storage.
CREATE INDEX versions_by_creator ON versions (created_by, created_at);
