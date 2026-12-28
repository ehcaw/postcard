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

## Milestone 3: Send privately

**Done when** someone without an account can sign in and open what I sent them, nobody else can, and revoking access works. See [DESIGN.md](DESIGN.md), "Identity and access".

- [x] **17.** Set up WorkOS
- [x] **18.** Add accounts and access checks (after 13, 14, 15)
- [x] **19.** Add web login (after 17, 18)
- [x] **20.** Add MCP login (after 17, 18)
- [x] **21.** Finish the viewer and access-denied pages (after 19)
- [x] **22.** Add `share` and `revoke` (after 20, 21)
- [x] **23.** Add `set_visibility` and the confirmation page (after 20, 21)
- [x] **24.** Go live without Cloudflare Access (after 19, 20, 21, 22, 23)
- [x] **25.** Prove the milestone (after 24)

Not in this milestone: editing in the browser, a dashboard, an editor role, shared workspaces, and sending email.

## Milestone 3 details

### 17. Set up WorkOS

- [x] Choose the hostname, because the redirect and MCP URLs depend on it: `usepostcard.app`
- [x] Check that production works without WorkOS's paid custom domain ($99 a month)
- [x] AuthKit with sign-up open and email verification on
- [x] Redirect and sign-out URLs, for production and local development
- [x] The `/mcp` URL as a resource indicator, and client registration for MCP clients: Client ID Metadata Documents, plus Dynamic Client Registration if a client we use needs it
- [x] API key stored as a Worker secret. IDs and domains are plain vars.
- [x] Steps written in `docs/workos-setup.md`

**Accept when** a test account can sign in on the hosted login page, and the OAuth metadata and signing keys load from their public URLs.

### 18. Add accounts and access checks

Depends on: 13, 14, 15

- [x] D1 migration: `users`, `sessions`, `grants`, and `visibility_requests`
- [x] The fixed user becomes a normal row with `can_create`. Existing artifacts stay with it. No email address goes into the repo.
- [x] One `can(user, action, artifact)` function, used by the wrapper page and every MCP tool
- [x] The user is passed in everywhere, and no query uses the fixed workspace or user ID

**Accept when** a table of tests covers every action for the creator, a person with a grant, another account, and a signed-out visitor, at each visibility. Today's behavior is unchanged.

### 19. Add web login

Depends on: 17, 18

- [x] Sign in with PKCE and `state`, then return to the original link
- [x] Create the account, or find it, from the verified email address and WorkOS user ID
- [x] `__Host-` session cookie, with only a hash of its ID in D1
- [x] Sign out here and at WorkOS
- [x] `Origin` check on every request that changes something

**Accept when** signing in from an artifact link returns to it, and tests show that a wrong `state`, an outside return address, an unverified email, an expired session, and a request from another origin are all refused.

### 20. Add MCP login

Depends on: 17, 18

- [x] Protected resource metadata, and 401 responses that point to it
- [x] Check each token's signature, issuer, audience, and expiry
- [x] Create or find the account on the first call
- [x] `create` refuses accounts without `can_create`, and says why
- [x] The old secret keeps working as the owner's account until ticket 24
- [x] The scripts in `scripts/prove` can use an OAuth token instead of the secret

**Accept when** Claude Code can connect by signing in, with no secret in its config, and a second account can neither create nor see my artifacts.

### 21. Finish the viewer and access-denied pages

Depends on: 19

- [x] A private link asks signed-out visitors to sign in
- [x] The access-denied page is the same for private and missing artifacts, names the signed-in account, and offers to switch
- [x] The viewer page shows the account and a way to sign out
- [x] Unlisted and public artifacts open without signing in
- [x] `X-Robots-Tag: noindex` on private and unlisted pages, and on all content files
- [x] Both pages work on a phone

**Accept when** tests show that a private and a missing artifact give the same status and page.

### 22. Add `share` and `revoke`

Depends on: 20, 21

- [x] `share` adds a view-only grant for an email address, and returns the link and who has access
- [x] A grant for someone without an account is linked at their first verified sign-in
- [x] `revoke` removes it, linked or not, and says that an open page can keep working for up to an hour
- [x] Sharing or revoking twice is harmless

**Accept when** a new account with the right email can open the artifact, one with another email can't, and after `revoke` a refresh shows the access-denied page.

### 23. Add `set_visibility` and the confirmation page

Depends on: 20, 21

- [x] Narrowing takes effect at once. Widening returns a confirmation link and changes nothing.
- [x] The page shows the title and new visibility, and changes it only when the creator presses the button
- [x] A request works once, expires after 15 minutes, and is replaced by a newer one
- [x] `list` and `read` show the visibility, and the text in `create` no longer says that only the owner can open links

**Accept when** tests show that MCP calls alone can't widen access, and that expired, used, replaced, and other people's requests are refused.

### 24. Go live without Cloudflare Access

Depends on: 19, 20, 21, 22, 23

- [x] Link the fixed user to my WorkOS account, by hand in D1
- [x] Security review of the login, access, and confirmation code
- [x] Check on the live site that both logins work while Access is still on
- [x] Remove the Access application, `src/access.ts`, and its vars
- [x] Remove the MCP secret from the code and from Cloudflare
- [x] Setup docs updated, including how to put Access back

**Accept when** my old artifacts open with the new login, the old secret gets a 401, and a signed-out visitor can't open a private artifact.

### 25. Prove the milestone

Depends on: 24

- [x] A person without an account signs in and opens an artifact shared with their email
- [x] A different account, and a signed-out browser, can't open it
- [x] After `revoke`, a refresh is refused, and the time until an open page stops working is measured
- [x] Unlisted and public links open signed out, and stop after going back to private
- [x] CPU time measured for a page view and an MCP call with the new login

**Accept when** the results are in DESIGN.md, with a decision on whether the free tier is still enough.

## Milestone 4: More formats

**Done when** I can send each format and it looks good on a phone. See [DESIGN.md](DESIGN.md), "Formats" and "Uploads".

- [x] **26.** Add rendering and the Markdown format
- [x] **27.** Add uploads
- [x] **28.** Add slideshows (after 26, 27)
- [x] **29.** Add spreadsheets (after 26)
- [ ] **30.** Prove the milestone (after 27, 28, 29)
- [x] **31.** Add `whoami` (after 20)

None of these wait for ticket 25. Tickets 26 and 27 don't depend on each other, but both change `publish.ts` and `mcp.ts`.

Not in this milestone: formulas, several sheets, showing Office files, fullscreen slides, speaker notes, code highlighting, resizing images, and a choice of themes.

## Milestone 4 details

### 26. Add rendering and the Markdown format

- [x] `create` accepts `format: "markdown"`, which needs `index.md` instead of `index.html`
- [x] Each `.md` file is rendered to an `.html` file at publish, and its manifest entry names the source
- [x] `edit` renders changed sources again, removes the output of deleted ones, and refuses changes to rendered files
- [x] `edit` takes the format from D1. `list` and `read` show the format, and `read` marks rendered files.
- [x] External links open in a new tab, and links between `.md` files work
- [x] Warnings name the source file
- [x] Hand-written `.html` files and `theme: "none"` are refused in this format
- [x] Rendered files count toward the version size, but not toward the text or file count limits
- [x] At most 100 KB of Markdown per call (first 256 KB, lowered after measuring)
- [x] CPU time measured on Cloudflare at 10, 100, and 256 KB, and the limit lowered to 100 KB
- [x] CPU time measured on Cloudflare again, with the WebAssembly parser

**Accept when** an agent can publish a Markdown file and change one line of it at the same link, and existing `html` artifacts, including ones with `.md` files, behave as before.

### 27. Add uploads

- [x] D1 migration: `uploads`. Apply it before merging, because the deploy stops if it is pending.
- [x] `request_upload` for up to 20 files, only for accounts with `can_create`
- [x] `PUT /upload/<upload_id>` stores the file with its hash. It refuses an expired or used link, or a wrong size.
- [x] `create` and `edit` accept `upload_id` instead of `content`
- [x] Content types for binary and Office files. HTML and source files are refused.
- [x] 200 MB of uploads per UTC day, counted from the sizes asked for
- [x] R2 lifecycle rule for `uploads/`, added to the setup script and docs. Check that R2 accepts one day.
- [x] Tool descriptions explain the steps, photo locations, and `data:` URIs for agents that can't upload
- [x] Check on the live site that a `create` with 20 uploads stays under the free plan's limit on calls to R2 and D1. Cloudflare's page lists both 50 and 1,000, and isn't clear about which applies. One with more than 70 calls to R2 worked, so 50 isn't the limit.
- [x] CPU time measured for a 5 MB upload, and for publishing 25 MB of uploads

**Accept when** an agent can publish a page with a photo from disk, and tests show that expired, used, and other people's uploads are refused.

### 28. Add slideshows

Depends on: 26, 27

- [x] `format: "slides"`, with one `index.md`. A `---` inside a code block doesn't start a slide.
- [x] One slide at a time on a computer, with arrow keys, buttons, and a slide number. One scrolling column on a phone.
- [x] Arrow keys work inside the wrapper's iframe, or the page shows that it needs a click first
- [x] Images fit their slide, and slides with too much text scroll instead of being cut off
- [x] Light, dark, and printing one slide per page
- [x] Every slide shows if the script doesn't run

**Accept when** an agent can turn an outline into a deck with images that reads well on a computer and a phone.

### 29. Add spreadsheets

Depends on: 26

- [x] `format: "sheet"`, with one `index.csv`. Quotes, commas and line breaks inside cells, and a byte order mark all work.
- [x] An error names the row if the CSV is broken or a row has the wrong number of cells
- [x] Cell text is escaped, because a CSV cell should never become HTML
- [x] The header stays in view, and wide tables scroll sideways, also on a phone
- [x] Sorting by column, both ways, usable with a keyboard. Numbers sort as numbers, and `2026-01-31` dates in order.
- [x] A link that downloads the CSV
- [x] At most 5,000 rows, changed if a phone can't handle that or can handle more (later lowered to 2,000 in ticket 30, for CPU time)

**Accept when** an agent can publish a CSV and change one cell, and a 5,000-row sheet scrolls and sorts smoothly on a phone.

### 30. Prove the milestone

Depends on: 27, 28, 29

- [ ] Each format sent as a private link and opened on a real iPhone, and an Android phone if there is one
- [x] Each format revised and rolled back on one link
- [x] An Office file and a PDF downloaded from a page on a computer. Browsers may refuse to show a PDF inside the sandboxed iframe, so pages should link to it as a download.
- [ ] The same two downloads on a phone
- [x] CPU time for publishing each format at its size limit
- [x] Limits on sheets lowered to 2,000 rows and 40,000 cells, because the old ones took about 68 ms

**Accept when** the results are in DESIGN.md, and any limit that proves too loose for the free tier is lowered.

### 31. Add `whoami`

Depends on: 20

- [x] `whoami` returns the connected account's email address and whether it can create
- [x] It explains a missing address, after another account verified it
- [x] The error for accounts without `can_create` names the account

**Accept when** tests show that two accounts each see only their own address.

## Milestone 5: Closed beta

**Done when** a few people outside my workspace use it without my help. See [DESIGN.md](DESIGN.md#closed-beta).

- [x] **32.** Add invites
- [x] **33.** Add quotas and rate limits (after 32)
- [x] **34.** Add reports (after 32)
- [x] **35.** Add takedowns (after 34)
- [x] **36.** Erase deleted artifacts (after 35)
- [ ] **37.** Prove the milestone (after 32 to 36)

## Milestone 5 details

### 32. Add invites

- [x] D1 migration for the whole milestone, which also makes the owner the admin
- [x] `invite`, `uninvite` and `list_invites`, only for the admin
- [x] An invite for an address without an account is used at its first sign-in
- [x] The error for accounts that can't create says that Postcard is invite-only

**Accept when** tests show that an invited address can create from its first sign-in, and nobody else can.

### 33. Add quotas and rate limits

- [x] Published versions and uploads per day, per account and for all accounts together
- [x] 500 MB of stored files per account
- [x] `whoami` shows what the account has used
- [x] Rate limits on `/mcp`, sign-in and reports

**Accept when** tests show that one account reaching its limit doesn't stop another.

### 34. Add reports

- [x] "Report" link on artifact pages, and a form at `/report/<id>`
- [x] The same answer for a private artifact as for a missing one
- [x] An email to the admin for the first open report about an artifact, without anything a stranger wrote
- [x] `list_reports` and `dismiss_reports`

**Accept when** someone who isn't signed in can report a public artifact, and the admin hears about it.

### 35. Add takedowns

- [x] `take_down` and `restore`
- [x] The creator sees the reason, and can only delete the artifact

**Accept when** tests show that a taken-down artifact can't be opened, read or changed by anyone.

### 36. Erase deleted artifacts

- [x] Daily job that erases files 30 days after `delete`, and keeps the rows
- [x] Taken-down artifacts are kept, and a failed run is tried again

**Accept when** tests show that only the files of old deleted artifacts are gone.

### 37. Prove the milestone

- [ ] [Email for reports](docs/cloudflare-setup.md#email-for-reports) set up, and a test report arrives by email
- [ ] On the live site: report, take down, and restore a throwaway artifact
- [ ] The daily job shows a successful run in Cloudflare's dashboard
- [ ] A few people invited, who publish and share something without help

**Accept when** what they got stuck on is written down here as tickets.

## After the closed beta

### 38. Add the Share popover

Depends on: 22, 23

- [x] Share button in the header of `/a/<id>`, only for the creator
- [x] Copies the link, and adds and removes people by email address
- [x] Changes the visibility. Its Save button counts as the confirmation.
- [x] The artifact doesn't reload

**Accept when** a creator can share a private artifact, and take it back, without an agent.
