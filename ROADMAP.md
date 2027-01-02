# Postcard Roadmap

## Purpose

An easy way to send content to people: an agent publishes it over MCP, and the recipient opens a link. Hosted entirely on Cloudflare, with WorkOS for identity.

## Decisions

- **MCP-forward.** Artifacts are made and edited through MCP. The web is for signing in, viewing, sharing, a small dashboard to find and delete your artifacts, confirmation pages, and a front page that says what Postcard is.
- **Static content only.** Artifacts have no backend of their own.
- **Multiple formats.** HTML/CSS, Markdown, slideshows, spreadsheets, and animations.
- **Immutable versions.** Every publish or edit creates a new version, so rollback is just moving a pointer.
- **Edits, not resends.** Agents send text replacements against a base version. Binary assets are uploaded separately.
- **Three visibility levels.** Public, unlisted link, and private. Private recipients must sign in. Anyone with the link can open an unlisted or public artifact, but unlisted ones ask search engines not to index them.
- **Private means the creator and people with a grant.** Being in the same workspace gives no access. Grants are view-only until there is editing for other people.
- **Owned by a person,** through a personal workspace. Shared workspaces come later.
- **Browser confirmation for wider access.** Artifacts start private. `set_visibility` is an MCP tool, but going unlisted or public only takes effect after a click in the browser, so an agent misled by something it read can't expose an artifact. Going back to private, and sharing with one email address, need no click.
- **Sharing sends no email.** `share` returns the link, and the creator sends it.
- **One subdomain per artifact.** People share `usepostcard.app/a/<id>`, a wrapper page that holds the login and access check. It shows the content in an iframe from `<content_id>.pointer.ink`, on a separate domain, so artifacts can't read each other's storage or reach the login session. One wildcard DNS record covers every artifact.
- **Host-only login cookie.** The session cookie uses the `__Host-` prefix and is never set for the parent domain.
- **D1 for metadata, R2 for files,** aiming to stay on Cloudflare's free tier.
- **No internet access from artifacts.** They use preset themes and their own files instead of CDNs. We can loosen this later.
- **Source formats:** slides and animations are stored as Markdown, and spreadsheets as CSV. Office files can be attached for download, but aren't shown.
- **Spreadsheet scope:** one sheet, with sorting. No formulas.
- **Animations are code, not video.** Scenes of HTML, CSS and SVG play in a player in the page. They cost no more than a slideshow, where hosting video would use up the free tier's storage. No export to video, and no sound.
- **Rendering at publish,** not in the viewer's browser, with a size limit to keep CPU time down.
- **Uploads go through the App Worker,** with a one-time link, instead of straight to R2 with a presigned URL. The reasons are in [DESIGN.md](DESIGN.md#uploads).
- **WorkOS for OAuth.**
- **Closed beta first,** to limit abuse. Creating needs an invite. Viewing never does.
- **The beta is managed over MCP,** with extra tools for the admin. No admin page.
- **Deleted artifacts are erased after 30 days.** Their rows stay, so that links are never used again. Artifacts that were taken down are kept.

## Proposed (confirm or change)

- [x] **Editor role:** added together with editing for other people, in milestone 7. Unlisted links only ever grant viewing.

## Non-goals for v1

- Artifact backends or server-side code
- Runtime features, such as shared storage, connectors, or AI calls from a page
- Open signup

## Milestones

### 1. Publish

- [x] MCP server with `create`, `read`, and `list`, locked to me with a secret (since replaced by WorkOS login)
- [x] Set up `pointer.ink` as its own Cloudflare zone, with a wildcard DNS record and Worker route, used only for artifact content
- [x] DNS-safe artifact IDs (lowercase letters and numbers)
- [x] Wrapper page at `/a/<id>`, with HTML rendered in an iframe on the artifact's subdomain
- [x] Cloudflare Access on the wrapper page, limited to me until milestone 3 (since removed)
- [x] One default theme
- [x] Prototype first: wrapper to iframe token handoff, with a multi-file page, in Safari, Chrome, and Firefox

**Done when** I can ask an agent for a page and open its link, and one artifact can't read another's storage.

### 2. Iterate

- [x] Limits on publishing, to stay inside the free tier
- [x] `edit` against a base version, rejecting stale edits
- [x] `list_versions`, `rollback`, and `delete`, with a short note on each version

**Done when** I can revise an artifact several times and roll back without its link changing.

### 3. Send privately

- [x] WorkOS login for the web and OAuth for MCP
- [x] `__Host-` session cookie, plus an `Origin` check on every request that changes something
- [x] Accounts, each with a personal workspace, and view-only grants
- [x] Only accounts on an allowlist can create. Anyone can sign in to view.
- [x] `share`, `revoke`, and `set_visibility`
- [x] Grants by email for people without an account yet
- [x] Confirmation page for going unlisted or public
- [x] Viewer page and a clear access-denied page
- [x] Prove it on the live site ([ticket 25](ISSUES.md#25-prove-the-milestone))

**Done when** someone without an account can sign in and open what I sent them, nobody else can, and revoking access works.

### 4. More formats

Tickets 26 to 30 in [ISSUES.md](ISSUES.md#milestone-4-more-formats).

- [x] Markdown
- [x] Uploads for images and other assets
- [x] Slideshows
- [x] Spreadsheets

**Done when** I can send each format and it looks good on a phone.

### 5. Closed beta

Tickets 32 to 37 in [ISSUES.md](ISSUES.md#milestone-5-closed-beta).

- [x] Invites required to create, but not to view
- [x] Quotas and rate limits
- [x] Reporting and takedowns
- [ ] A few people use it ([ticket 37](ISSUES.md#37-prove-the-milestone))

**Done when** a few people outside my workspace use it without my help.

### 6. Animations

Tickets 39 to 41 in [ISSUES.md](ISSUES.md#milestone-6-animations).

- [x] Prototype of the player, to fix how it keeps time ([ticket 39](ISSUES.md#39-prototype-the-player))
- [x] `format: "animation"`, with scenes in one `index.md` and a player with play, pause, and scrubbing ([ticket 40](ISSUES.md#40-add-the-animation-format))
- [x] Prove it on a computer and a phone ([ticket 41](ISSUES.md#41-prove-the-milestone))

**Done when** an agent can turn a short brief into an animation that plays and scrubs smoothly on a computer and a phone.

### 7. Editing together

Tickets 42 to 53 in [ISSUES.md](ISSUES.md#milestone-7-editing-together), with long versions in [docs/tickets/](docs/tickets/README.md). The prototype they start from is a patch in [a gist](https://gist.github.com/ehcaw/f7934b50d6dda50d19a52c8009506eeb).

- [ ] One room per artifact, on Cloudflare's Durable Objects with PartyServer, that every open page connects to
- [ ] Open pages show a banner when a new version is published, and reload when access is lost
- [ ] An editor role, given with `share` or in the Share popover
- [ ] Editors change the text files of an artifact in the browser, together, with a live preview, and publish it as the next version
- [ ] A version published by an agent meanwhile wins, and replaces the browser's draft
- [ ] Prove it in two browsers on the live site

**Done when** two people can change an artifact's text in the browser at the same time, see a live preview, and publish it, and everyone who has the page open sees that there is a new version.

## Later

- [x] Share an artifact from its own page, not only over MCP ([ticket 38](ISSUES.md#38-add-the-share-popover))
- Exporting animations to video, and sound in animations. Export would run in the viewer's browser, so that we store no video.
- Larger video uploads, with their own quota, once people ask for them. They likely need the Workers paid plan and R2 storage past the free 10 GB.
- Interactive artifacts. This changes the non-goal above about runtime features. Milestone 7's room may be a start.
- More editing in the browser: adding and deleting files, uploading pictures, and merging a draft with an agent's version instead of replacing it.

## Open questions

- What happens to private artifacts when their creator leaves a workspace?
- Do links always show the latest version, or can they be pinned?
