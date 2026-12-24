-- Milestone 2, ticket 12.

-- A short message about the version, like a commit message. Older versions have none.
ALTER TABLE versions ADD COLUMN note TEXT;

-- For counting the versions published today (DESIGN.md, "Limits").
CREATE INDEX versions_by_time ON versions (created_at);
