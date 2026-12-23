# Issues

## Milestone 1: Publish

**Done when** I can ask an agent for a page and open its link, and one artifact can't read another's storage. See [DESIGN.md](DESIGN.md).

- [x] **1.** Scaffold the repo
- [x] **2.** Set up Cloudflare
- [ ] **3.** Prototype the signed iframe (after 1, 2)
- [x] **4.** Build storage and publishing (after 1, 3)
- [x] **5.** Build signed tokens (after 1, 3)
- [x] **6.** Build the content Worker (after 4, 5)
- [ ] **7.** Build the wrapper page (after 4, 5, 6)
- [ ] **8.** Build the MCP server with `create` (after 4)
- [ ] **9.** Add `read` and `list` (after 8)
- [ ] **10.** Add the default theme and warnings (after 8)
- [ ] **11.** Prove the milestone (after 6, 7, 8, 9, 10)

## Details

### 1. Scaffold the repo

- [x] TypeScript workspace with an app Worker, a content Worker, and a shared package
- [x] Both run locally with local D1 and R2
- [x] Type checking and tests run with one command

**Accept when** a fresh clone can start both Workers and pass a sample test.

### 2. Set up Cloudflare

- [x] Buy `pointer.ink` or choose another content domain, and add it as its own zone
- [x] Wildcard DNS record and Worker route for `*.pointer.ink`
- [x] Route `shard.wache.dev` to the app Worker
- [x] Create the D1 database and a private R2 bucket
- [x] Cloudflare Access on `shard.wache.dev/a/*`, allowing only my email. `/mcp` stays outside it.
- [x] Turn off `workers.dev` and preview URLs for both Workers, so nothing bypasses Access

**Accept when** both hostnames reach their Worker over HTTPS, and `/a/test` asks me to log in.

### 3. Prototype the signed iframe

Depends on: 1, 2

- [x] Hard-coded page with separate CSS, JS module, image, and font files, loaded through `/t/<token>/`
- [x] The design's CSP and sandbox settings applied
- [ ] Tried in Safari, Chrome, and Firefox, including `localStorage`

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
- [x] Private key stored as a secret on the app Worker only (binding and [docs](docs/cloudflare-setup.md#token-keys-ticket-5) done; the `wrangler secret put` step is still yours to run)

**Accept when** tests reject expired, altered, and wrongly signed tokens.

### 6. Build the content Worker

Depends on: 4, 5

- [x] Verify the token and match its `content_id` to the hostname
- [x] Look up the path in the manifest and stream the blob
- [x] Security headers on every response, including errors

**Accept when** a token for one artifact fails on another's hostname, and unknown paths return 404.

### 7. Build the wrapper page

Depends on: 4, 5, 6

- [ ] `/a/<id>` loads the artifact, signs a token, and shows the iframe
- [ ] Verify the Cloudflare Access token in the Worker, not just at the edge
- [ ] Title, not-found page, and a layout that works on a phone

**Accept when** a published artifact opens from its link on desktop and phone.

### 8. Build the MCP server with `create`

Depends on: 4

- [ ] Stateless `/mcp` endpoint protected by a bearer secret
- [ ] `create` publishes HTML and returns the ID, URL, version, and warnings
- [ ] Tool description explains the no-internet rule and relative paths

**Accept when** Claude Code can create an artifact, and a request with a missing or wrong secret is refused.

### 9. Add `read` and `list`

Depends on: 8

- [ ] `read` returns the file list, or one file by path
- [ ] `list` returns artifacts newest first, in pages

**Accept when** an agent can find an artifact it made in an earlier session and read its source.

### 10. Add the default theme and warnings

Depends on: 8

- [ ] One default theme with light and dark modes
- [ ] Theme CSS copied into the version at publish time
- [ ] Warnings for external URLs and root-relative paths

**Accept when** a plain, unstyled HTML page looks good with the theme, and a page using a CDN returns a warning naming the URL.

### 11. Prove the milestone

Depends on: 6, 7, 8, 9, 10

- [ ] Two artifacts that try to read each other's storage and files, and fail
- [ ] An artifact that tries to load, `fetch`, and navigate to another site, and fails
- [ ] CPU time measured for viewing, and for publishing 10 KB, 100 KB, and 1 MB

**Accept when** the results are in DESIGN.md, with a decision on whether the free tier is enough.
