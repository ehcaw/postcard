# Issues

## Milestone 1: Publish

**Done when** I can ask an agent for a page and open its link, and one artifact can't read another's storage. See [DESIGN.md](DESIGN.md).

- [x] **1.** Scaffold the repo
- [x] **2.** Set up Cloudflare
- [x] **3.** Prototype the signed iframe (after 1, 2)
- [x] **4.** Build storage and publishing (after 1, 3)
- [x] **5.** Build signed tokens (after 1, 3)
- [x] **6.** Build the content Worker (after 4, 5)
- [x] **7.** Build the wrapper page (after 4, 5, 6)
- [x] **8.** Build the MCP server with `create` (after 4)
- [x] **9.** Add `read` and `list` (after 8)
- [x] **10.** Add the default theme and warnings (after 8)
- [x] **11.** Prove the milestone (after 6, 7, 8, 9, 10)

## Details

### 1. Scaffold the repo

- [x] TypeScript workspace with an app Worker, a content Worker, and a shared package
- [x] Both run locally with local D1 and R2
- [x] Type checking and tests run with one command

**Accept when** a fresh clone can start both Workers and pass a sample test.

### 2. Set up Cloudflare

- [x] Buy `pointer.ink` or choose another content domain, and add it as its own zone
- [x] Wildcard DNS record and Worker route for `*.pointer.ink`
- [x] Route `usepostcard.app` to the app Worker
- [x] Create the D1 database and a private R2 bucket
- [x] Cloudflare Access on `usepostcard.app/a/*`, allowing only my email. `/mcp` stays outside it.
- [x] Turn off `workers.dev` and preview URLs for both Workers, so nothing bypasses Access

**Accept when** both hostnames reach their Worker over HTTPS, and `/a/test` asks me to log in.

### 3. Prototype the signed iframe

Depends on: 1, 2

- [x] Hard-coded page with separate CSS, JS module, image, and font files, loaded through `/t/<token>/`
- [x] The design's CSP and sandbox settings applied
- [x] Tried in Safari, Chrome, and Firefox, including `localStorage`

**Accept when** the results are written into DESIGN.md, and any design change is made before ticket 4 starts.

### 4. Build storage and publishing

Depends on: 1, 3

- [x] D1 migration for `artifacts` and `versions`
- [x] Random, DNS-safe IDs
- [x] Publish function: validate, write blobs, write manifest, then move the pointer
- [x] Path, file size, version size, and text size limits enforced

**Accept when** tests show that a failed publish leaves the live version unchanged, a stale base version is rejected, and invalid paths such as `../x` are refused.

### 5. Build signed tokens

Depends on: 1, 3

- [x] Sign with a private key, verify with a public key
- [x] Token holds `content_id`, `version_id`, and a one-hour expiry
- [x] Private key stored as a secret on the app Worker only ([docs](docs/cloudflare-setup.md#token-keys-ticket-5))

**Accept when** tests reject expired, altered, and wrongly signed tokens.

### 6. Build the content Worker

Depends on: 4, 5

- [x] Verify the token and match its `content_id` to the hostname
- [x] Look up the path in the manifest and stream the blob
- [x] Security headers on every response, including errors

**Accept when** a token for one artifact fails on another's hostname, and unknown paths return 404.

### 7. Build the wrapper page

Depends on: 4, 5, 6

- [x] `/a/<id>` loads the artifact, signs a token, and shows the iframe
- [x] Verify the Cloudflare Access token in the Worker, not just at the edge
- [x] Title, not-found page, and a layout that works on a phone

**Accept when** a published artifact opens from its link on desktop and phone.

### 8. Build the MCP server with `create`

Depends on: 4

- [x] Stateless `/mcp` endpoint protected by a bearer secret
- [x] `create` publishes HTML and returns the ID, URL, version, and warnings
- [x] Tool description explains the no-internet rule and relative paths

**Accept when** Claude Code can create an artifact, and a request with a missing or wrong secret is refused.

### 9. Add `read` and `list`

Depends on: 8

- [x] `read` returns the file list, or one file by path
- [x] `list` returns artifacts newest first, in pages

**Accept when** an agent can find an artifact it made in an earlier session and read its source.

### 10. Add the default theme and warnings

Depends on: 8

- [x] One default theme with light and dark modes
- [x] Theme CSS copied into the version at publish time
- [x] Warnings for external URLs and root-relative paths

**Accept when** a plain, unstyled HTML page looks good with the theme, and a page using a CDN returns a warning naming the URL.

### 11. Prove the milestone

Depends on: 6, 7, 8, 9, 10

- [x] Two artifacts that try to read each other's storage and files, and fail
- [x] An artifact that tries to load, `fetch`, and navigate to another site, and fails
- [x] CPU time measured for viewing, and for publishing 10 KB, 100 KB, and 1 MB

**Accept when** the results are in DESIGN.md, with a decision on whether the free tier is enough.

## Milestone 2: Iterate

**Done when** I can revise an artifact several times and roll back without its link changing. See [DESIGN.md](DESIGN.md).

- [x] **12.** Add free-tier limits and version notes (after 8)
- [x] **13.** Add `edit` (after 9, 12)
- [x] **14.** Add `list_versions` and `rollback` (after 9, 12)
- [x] **15.** Add `delete` (after 6, 9)
- [x] **16.** Prove the milestone (after 13, 14, 15)

## Milestone 2 details

### 12. Add free-tier limits and version notes

Depends on: 8

- [x] At most 50 files per `create`, and 100 per version (now 1,000), not counting the theme's files
- [x] At most 100 published versions per UTC day, counted in D1 before anything is written to R2
- [x] Errors name the limit, and say when the daily one resets
- [x] D1 migration: optional `note` on `versions`, and an index for the daily count
- [x] `create` accepts a `note` of up to 200 characters

**Accept when** tests show that a call over any limit writes nothing to R2 or D1, and existing versions still open.

### 13. Add `edit`

Depends on: 9, 12

- [x] Text replacements, where `old_text` must match exactly once
- [x] Whole files added or replaced with `files`, and removed with `delete_paths`
- [x] All changes apply, or none do. Errors name the edit that failed and why.
- [x] A stale `base_version` is refused, and the error names the live version
- [x] At most 50 text replacements and 20 changed files per call. The full new size of every changed file counts toward the 1 MB text limit.
- [x] New pages get the theme if the base version has it, and `_theme/` can't be changed
- [x] Optional `note`, and warnings for the changed files

**Accept when** an agent can read an artifact and change one line without resending the file, and a stale or partly wrong edit changes nothing.

### 14. Add `list_versions` and `rollback`

Depends on: 9, 12

- [x] `list_versions` returns each version's ID, number, note, date, and whether it is live, newest first, in pages
- [x] `rollback` moves the live pointer to another version of the same artifact, and creates no new version
- [x] `rollback` requires `base_version`, and is refused if that is no longer the live version

**Accept when** rolling back shows the old page at the same link, a stale rollback changes nothing, and the next edit gets a new highest number.

### 15. Add `delete`

Depends on: 6, 9

- [x] Set `deleted_at`, and keep the rows and files
- [x] Every query leaves out deleted artifacts, in MCP and on the wrapper page
- [x] Write a deleted marker to R2, which the content Worker checks, because it can't see D1
- [x] Deleting again succeeds, and writes the marker if it is missing
- [x] The tool is marked as destructive, so clients can ask first

**Accept when** a deleted artifact is gone from every tool and its link, the content Worker refuses its unexpired tokens within a minute, and its content name is never reused.

### 16. Prove the milestone

Depends on: 13, 14, 15

- [x] An agent revises a live artifact several times, then rolls back, all on one link
- [x] A deleted artifact stops being served on the live site
- [x] CPU time measured for a small edit to a 1 MB file

**Accept when** the results are in DESIGN.md, and any limit that proves too loose for the free tier is lowered.
