# Postcard Roadmap

## Purpose

An easy way to send content to people: an agent publishes it over MCP, and the recipient opens a link. Hosted entirely on Cloudflare, with WorkOS for identity.

## Decisions

- **MCP-forward.** Artifacts are managed through MCP. The web is only for signing in, viewing, and small confirmation pages.
- **Static content only.** Artifacts have no backend of their own.
- **Multiple formats.** HTML/CSS, Markdown, slideshows, and spreadsheets.
- **Immutable versions.** Every publish or edit creates a new version, so rollback is just moving a pointer.
- **Edits, not resends.** Agents send text replacements against a base version. Binary assets use presigned uploads.
- **Three visibility levels.** Public, unlisted link, and private. Private recipients must sign in. Anyone with the link can open an unlisted or public artifact, but unlisted ones ask search engines not to index them.
- **Private means the creator and people with a grant.** Being in the same workspace gives no access. Grants are view-only until there is editing for other people.
- **Owned by a person,** through a personal workspace. Shared workspaces come later.
- **Browser confirmation for wider access.** Artifacts start private. `set_visibility` is an MCP tool, but going unlisted or public only takes effect after a click in the browser, so an agent misled by something it read can't expose an artifact. Going back to private, and sharing with one email address, need no click.
- **Sharing sends no email.** `share` returns the link, and the creator sends it.
- **One subdomain per artifact.** People share `usepostcard.app/a/<id>`, a wrapper page that holds the login and access check. It shows the content in an iframe from `<content_id>.pointer.ink`, on a separate domain, so artifacts can't read each other's storage or reach the login session. One wildcard DNS record covers every artifact.
- **Host-only login cookie.** The session cookie uses the `__Host-` prefix and is never set for the parent domain.
- **D1 for metadata, R2 for files,** aiming to stay on Cloudflare's free tier.
- **No internet access from artifacts.** They use preset themes and their own files instead of CDNs. We can loosen this later.
- **WorkOS for OAuth.**
- **Closed beta first,** to limit abuse.

## Proposed (confirm or change)

- [ ] **Editor role:** added together with editing for other people. Unlisted links only ever grant viewing.
- [ ] **Source formats:** slides and spreadsheets are stored as text (Markdown, CSV/JSON). Office files are download-only.

## Non-goals for v1

- Artifact backends or server-side code
- Runtime features, such as shared storage, connectors, or AI calls from a page
- Editing content in the browser
- A management dashboard
- Open signup

## Milestones

### 1. Publish

- [ ] MCP server with `create`, `read`, and `list`, locked to me with a secret
- [ ] Set up `pointer.ink` as its own Cloudflare zone, with a wildcard DNS record and Worker route, used only for artifact content
- [ ] DNS-safe artifact IDs (lowercase letters and numbers)
- [ ] Wrapper page at `/a/<id>`, with HTML rendered in an iframe on the artifact's subdomain
- [ ] Cloudflare Access on the wrapper page, limited to me until milestone 3
- [ ] One default theme
- [x] Prototype first: wrapper to iframe token handoff, with a multi-file page, in Safari, Chrome, and Firefox

**Done when** I can ask an agent for a page and open its link, and one artifact can't read another's storage.

### 2. Iterate

- [ ] Limits on publishing, to stay inside the free tier
- [x] `edit` against a base version, rejecting stale edits
- [ ] `list_versions`, `rollback`, and `delete`, with a short note on each version

**Done when** I can revise an artifact several times and roll back without its link changing.

### 3. Send privately

- [ ] WorkOS login for the web and OAuth for MCP
- [ ] `__Host-` session cookie, plus an `Origin` check on every request that changes something
- [ ] Accounts, each with a personal workspace, and view-only grants
- [ ] Only accounts on an allowlist can create. Anyone can sign in to view.
- [ ] `share`, `revoke`, and `set_visibility`
- [ ] Grants by email for people without an account yet
- [ ] Confirmation page for going unlisted or public
- [ ] Viewer page and a clear access-denied page

**Done when** someone without an account can sign in and open what I sent them, nobody else can, and revoking access works.

### 4. More formats

- [ ] Markdown
- [ ] Presigned uploads for images and other assets
- [ ] Slideshows
- [ ] Spreadsheets

**Done when** I can send each format and it looks good on a phone.

### 5. Closed beta

- [ ] Invites required to create, but not to view
- [ ] Quotas and rate limits
- [ ] Reporting and takedowns

**Done when** a few people outside my workspace use it without my help.

## Open questions

- What happens to private artifacts when their creator leaves a workspace?
- When are deleted artifacts removed for good? Until this is decided, their files are kept but not served.
- Do links always show the latest version, or can they be pinned?
- Do spreadsheets need formulas, sorting, or multiple sheets?
