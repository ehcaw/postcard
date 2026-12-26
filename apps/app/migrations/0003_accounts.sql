-- Milestone 3, ticket 18: accounts, web sessions, sharing, and visibility changes (DESIGN.md, "Identity and access").

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  -- Null only for the owner's row below, until it is linked by hand (ticket 24).
  workos_user_id TEXT UNIQUE,
  -- Verified by WorkOS, in lowercase. Not unique, because an address can move to another account.
  email TEXT CHECK (email = lower(email)),
  workspace_id TEXT NOT NULL,
  can_create INTEGER NOT NULL DEFAULT 0 CHECK (can_create IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE INDEX users_by_email ON users (email);

-- The fixed user of milestones 1 and 2 becomes a normal account, which keeps its artifacts.
INSERT INTO users (id, workspace_id, can_create, created_at)
VALUES ('u0000000000000000001', 'w0000000000000000001', 1, unixepoch() * 1000);

CREATE TABLE sessions (
  -- A hash, so reading this table doesn't let anyone sign in.
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  workos_session_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE grants (
  artifact_id TEXT NOT NULL REFERENCES artifacts (id),
  email TEXT NOT NULL CHECK (email = lower(email)),
  -- Null until someone signs in with that verified address. Only a linked grant gives access.
  user_id TEXT REFERENCES users (id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, email)
);

-- For linking grants at the first sign-in.
CREATE INDEX grants_by_email ON grants (email);

CREATE TABLE visibility_requests (
  id TEXT PRIMARY KEY,
  -- Unique, so a newer request replaces the one before.
  artifact_id TEXT NOT NULL UNIQUE REFERENCES artifacts (id),
  requested_by TEXT NOT NULL REFERENCES users (id),
  -- Only widening needs a request.
  visibility TEXT NOT NULL CHECK (visibility IN ('unlisted', 'public')),
  expires_at INTEGER NOT NULL
);

-- list now shows a person's own artifacts, not a workspace's.
CREATE INDEX artifacts_by_creator ON artifacts (created_by, created_at);
DROP INDEX artifacts_by_workspace;
