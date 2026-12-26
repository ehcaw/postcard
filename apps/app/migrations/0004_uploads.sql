-- Milestone 4, ticket 27: files sent with PUT before they are published (DESIGN.md, "Uploads").

CREATE TABLE uploads (
  -- Also the secret in the upload link.
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  -- As asked for. The file must have exactly this size.
  size INTEGER NOT NULL,
  -- Lowercase hex SHA-256. Null until the file has been sent.
  hash TEXT,
  created_at INTEGER NOT NULL,
  -- When the link stops accepting the file. A file that was sent can be published for longer.
  expires_at INTEGER NOT NULL
);

-- For adding up the sizes asked for today.
CREATE INDEX uploads_by_time ON uploads (created_at);
