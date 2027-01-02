-- What a grant lets its person do (DESIGN.md, "Sharing"). Every grant so far was to view.
ALTER TABLE grants ADD COLUMN role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'editor'));
