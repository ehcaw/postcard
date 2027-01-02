# Postcard System Design

Status: agreed for milestone 1, not yet proven. See [ROADMAP.md](ROADMAP.md) for scope.

## Overview

```mermaid
flowchart LR
  Agent[MCP client] -->|/mcp| App
  Viewer[Browser] -->|/a/id| App
  Viewer -->|iframe, signed URL| Content
  App[App Worker<br/>usepostcard.app] --> D1[(D1<br/>metadata)]
  App -->|read and write| R2[(R2<br/>files)]
  Content[Content Worker<br/>*.pointer.ink] -->|read only| R2
  App -->|sign-in| WorkOS
  Viewer -->|WebSocket| App
  App --> Room[(Room<br/>one per artifact)]
  Content -->|DraftFiles, previews| App
```

The room and the draft previews are planned for milestone 7 ([Editing together](#editing-together)).

There are two Workers:

- **App Worker** is trusted. It handles MCP, login, access checks, the wrapper page, and all writes.
- **Content Worker** serves untrusted files. It has no D1 binding and no login session. It verifies a signed URL, reads a file from R2, and returns it. R2 bindings can't be made read-only, so "read only" is a rule in our code.

## Viewing an artifact

1. The browser opens `usepostcard.app/a/<id>`.
2. The App Worker loads the artifact from D1 and checks access.
3. It signs a one-hour token containing `content_id`, `version_id`, and `exp`. This happens on every page load, so the share link itself never changes or expires.
4. The wrapper page loads an iframe from `<content_id>.pointer.ink/t/<token>/index.html`.
5. The Content Worker checks the signature, the expiry, and that the hostname matches `content_id`, then serves the file.

Every artifact uses this path, including public ones, so there is only one flow to get right.

The Content Worker decodes the path, maps `""` and paths ending in `/` to that folder's `index.html`, and looks it up in the version's manifest. Unknown paths, and paths publishing would refuse, return 404. Versions never change, so manifests are cached in memory, and manifests and blobs are kept in Cloudflare's edge cache for a week, well inside the 30 days before a deleted artifact's files are erased. The cache is read only after the token, deleted and manifest checks. Blobs are keyed by hash, so files shared by artifacts, such as the theme's fonts, are read from R2 once. Files a page asks for at once share one manifest read and one deleted check. Responses are `Cache-Control: private, immutable` for no longer than the token has left, with the blob's hash as the ETag, and support `Range` (for video, read straight from R2) and `If-None-Match`. HEAD and `If-None-Match` are answered from the manifest.

- **Token in the path, not a cookie.** Relative URLs such as `style.css` keep the token automatically, and nothing depends on third-party cookies. Root-relative URLs such as `/style.css` lose it, so publishing warns about them.
- **Signed with a key pair.** The App Worker holds the private key. The Content Worker holds only the public key, so it can't issue tokens.
- **Revocation isn't instant.** A page that is already open keeps working until its token expires. Files loaded after expiry fail.
- **Deleting is faster (milestone 2).** The Content Worker can't see D1, so `delete` also writes a marker to R2. The Content Worker checks for it before serving a file, and remembers "not deleted" for at most a minute after R2 was asked, in memory and in the edge cache. A deleted artifact gets a 410. Files a browser has already cached can still show there until the token would have expired.
- **Separate `content_id`.** For an unlisted artifact, the ID in the link is the secret. Hostnames are visible to DNS resolvers, so the hostname uses a different ID: a friendly name such as `humble-dolphin`, which isn't secret, because it gives nothing without a token. The share link keeps its random ID.
- **Content names are never reused.** The subdomain is the browser origin, so a new artifact on an old name would inherit its `localStorage` and cookies. `content_id` is unique, and artifact rows are only soft-deleted, so a name stays taken forever. If delete ever becomes permanent, the names must be kept in a tombstone table. Short names (about 37,000 adjective-noun pairs) fall back to adding a four-digit number when the ones tried are taken.

### Headers

- Content: `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and this policy:

  ```
  Content-Security-Policy:
    default-src 'self' 'unsafe-inline' data: blob:;
    form-action 'none';
    base-uri 'none';
    frame-ancestors https://usepostcard.app
  ```

- Wrapper: `Content-Security-Policy` with `frame-src https://*.pointer.ink blob: data:`, so an artifact can't navigate its iframe to another site. `blob:` and `data:` let Firefox and Safari download files that an artifact generates. Pages opened that way keep the artifact's own policy. `font-src 'self'` is for the theme's font, which the App Worker serves at `/_theme/`, outside `/a`, so that it also loads for signed-out visitors. `img-src 'self'` is for the tab icon, served the same way at `/_brand/`. The page's one script, for the light and dark button and the Share popover, is allowed by its hash (`script-src 'sha256-…'`). Only the creator's page has `connect-src 'self'`, which the popover needs. Our other pages allow no scripts.
- Iframe: `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"`. `allow-same-origin` is safe because the content is on a different origin from the wrapper. Top-level navigation stays blocked.

### Link previews

- Public and unlisted artifacts have link preview tags, with a picture made for each version at `/_og/<id>/<version id>.png`. It shows the title, the format, the version, and its date, next to an outline of the format, and never the content. Private artifacts get no preview tags, because a chat app's crawler can't open them anyway.
- The route checks access like the page does, so it works signed out only for public and unlisted artifacts, and only for the live version. Making an artifact private stops it at once. Chat apps and browsers may keep a copy for a day (`max-age=86400`).
- The App Worker draws it as SVG and turns it into a PNG with resvg (`@resvg/resvg-wasm`), which adds about 1 MB, compressed, to the Worker. Drawing takes 15 to 50 ms. Pictures are kept in Cloudflare's cache by version, after the access check.
- The font is Aileron, which covers Latin only. A title with other characters gets our own picture instead.

### No internet access

Artifacts can only load their own files. Scripts, styles, fonts, images, and `fetch` calls to other sites are blocked. Inline code works, and links to other sites work if they open in a new tab.

- **Themes replace CDNs.** Postcard provides preset themes. The chosen theme's CSS is copied into the version at publish time, so later theme changes don't alter old versions. The look and classes are in [docs/theme.md](docs/theme.md).
- **Agents are told.** Tool descriptions state the rule, and `create` and `edit` return warnings listing any external URLs found.
- This can be loosened later if it proves too strict.

### Isolation results

`node scripts/prove/isolation.mjs` runs both Workers locally under their real hostnames and opens a hostile artifact in a real browser, next to a victim artifact and an outside site that records every request it gets. Each attack also runs with our policy removed, to show whether it works when nothing stops it. Tested in Chrome 159 (Helium, macOS), not yet in Safari or Firefox.

| Attempt | Result |
| --- | --- |
| Read another artifact's `localStorage`, `sessionStorage`, cookies, IndexedDB, cache storage, or broadcast messages | fails |
| Load another artifact's files, even with its full signed URL | fails |
| Use one artifact's token on another's hostname | 403 |
| Load from another site (29 ways, including `fetch`, scripts, fonts, frames, and workers) | fails |
| Move the frame or the tab to another site (8 ways) | fails |
| Serve its own page from a service worker, without our headers | **worked**, now fixed |
| Contact another site over WebRTC | **works**, known gap |
| Plant a cookie that other artifacts can see | **works**, known gap |

Three of the 29 loads (beacon, speculation rules, link ping) also failed without our policy in this browser, so the test doesn't prove that the policy stops them.

- **Service workers are refused.** One could answer its page's own requests with a page that has no security policy, and so reach any site. The Content Worker returns 403 when the request has the `Service-Worker` header, which browsers add when they fetch a service worker's script. Ordinary workers still work.
- **WebRTC gap.** A script in an artifact can send data to a server its author chose. The policy that should stop this (`webrtc 'block'`) had no effect in Chrome 159. So "no internet" stops ordinary loading, but not a determined, hostile artifact.
- **Cookie gap.** Artifacts share the parent domain `pointer.ink`, so one can set a cookie for all of them. It can't read theirs, and we never use cookies on that domain. It could still confuse an artifact that uses cookies, or set so many that requests fail. We accept this for the closed beta: creators are invited, and a hostile artifact can be taken down. A cookie it planted stays in that browser until it expires or is cleared. The tool description tells agents to save data in `localStorage`, which is separate for each artifact. We don't plan to join the [Public Suffix List](https://publicsuffix.org), the full fix. Look at the gap again before open signup.
- **New tabs reach other sites by design,** so a link the viewer clicks can carry data out in its URL.

### Prototype results

Ticket 3 tested this flow with a hard-coded multi-file page (`prototype/signed-iframe`), served through `/t/<token>/` with the headers and sandbox above. The prototype has since been removed; it is in the git history.

| Check | Chrome 159 (macOS) | WebKit, Safari 27.2's engine (macOS) | Firefox 162 (macOS) |
| --- | --- | --- | --- |
| Inline script, relative module, stylesheet, font, subfolder image, own `fetch` | works | works | works |
| Root-relative URL loses the token | 404, as expected | fails, as expected | fails, as expected |
| `fetch`, image, and script from another site | blocked | blocked | blocked |
| Move the tab, or submit a form to another site | not tested here | blocked | blocked |
| `localStorage`, `sessionStorage`, IndexedDB, partitioned cookie | work on first load | work, kept on reload | work, kept on reload |
| `localStorage` and IndexedDB after a browser restart | not yet tested | **wiped** | kept |
| Partitioned cookie after a browser restart | not yet tested | kept | kept |
| Download a generated file (`blob:` or `data:` link) | not tested | **was blocked**, now fixed | **was blocked**, now fixed |
| Wrong host, expired token | 403 (checked with curl) | expired: 403 | expired: 403 |

The WebKit and Firefox runs used both Workers locally under their real hostnames, with the real wrapper policy. WebKit ran in a small test app that uses the system's WebKit. In Safari itself, the live page passed the automatic checks, and `localStorage` was wiped when Safari quit, as in the test app.

- **Safari forgets artifact storage when it quits.** WebKit keeps `localStorage` and IndexedDB inside another site's iframe only until the browser closes. The same page opened directly kept its data. Reloads are fine, and a partitioned cookie survives, but it only holds about 4 KB. An artifact that must remember data in Safari needs storage on our side.
- **Generated downloads needed a wrapper change.** WebKit and Firefox check such a download against the wrapper's `frame-src`, which now allows `blob:` and `data:`. An artifact can move its frame to such a page, but the page keeps the artifact's policy: none of its requests to another site got out in Chrome, WebKit, or Firefox.

## Storage

### R2

```
c/<content_id>/blobs/<sha256>
c/<content_id>/versions/<version_id>/manifest.json
c/<content_id>/deleted
uploads/<upload_id>
```

The manifest maps each path to a blob hash, size, and content type. An edit writes only the changed files plus a new manifest. Blobs are never shared between artifacts, which keeps deletion simple.

### D1

| Table | Main columns | Milestone |
|---|---|---|
| `artifacts` | `id`, `content_id`, `workspace_id`, `created_by`, `title`, `format`, `visibility`, `current_version_id`, `deleted_at`, `taken_down_at`, `takedown_reason`, `purged_at` (the last three: milestone 5) | 1 |
| `versions` | `id`, `artifact_id`, `number`, `created_by`, `created_at`, `note` (milestone 2), `bytes` (5) | 1 |
| `users` | `id`, `workos_user_id`, `email`, `workspace_id`, `can_create`, `is_admin` (5) | 3 |
| `sessions` | `id_hash`, `user_id`, `workos_session_id`, `expires_at` | 3 |
| `grants` | `artifact_id`, `email`, `user_id`, `created_at` | 3 |
| `visibility_requests` | `id`, `artifact_id`, `requested_by`, `visibility`, `expires_at` | 3 |
| `uploads` | `id`, `user_id`, `size`, `hash`, `created_at`, `expires_at` | 4 |
| `invites` | `email`, `created_by`, `created_at` | 5 |
| `reports` | `id`, `artifact_id`, `user_id`, `reason`, `details`, `created_at`, `resolved_at` | 5 |

Milestones 1 and 2 used one fixed workspace and user ID. That user is now the owner's account, [linked by hand](docs/workos-setup.md#8-link-the-owners-account) to their WorkOS user. Tables for workspaces and memberships wait until workspaces can be shared, because until then nothing would read them.

IDs are random, with at least 100 bits, in lowercase letters and numbers. The exception is `content_id`, a friendly name (see "Viewing an artifact").

## Publishing

1. Validate paths, sizes, and content types, then check the account's [limits](#limits).
2. Write new blobs to R2, then the manifest.
3. In one D1 batch, insert the version and move `current_version_id`, both only if it still names the base version.
4. If no row changed, return a conflict that names the live version.

Viewers never see a half-published version, because the pointer moves last. A failed publish can leave unused files in R2. They go when the artifact is [erased](#cleanup), or stay if the artifact was never made. `version_id` is random, so concurrent publishes can't overwrite each other's manifest. `number` is for display, and is always one more than the highest so far, even after a rollback.

**Rollback** only moves `current_version_id`, and only if it still names the base version. It creates no version, so the history doesn't show it. All versions share one browser origin, so an old page may find data that a newer one saved.

**Delete** sets `deleted_at` and then writes the R2 marker. If the marker can't be written, the tool says to call it again, which writes it. The files are kept for 30 days, so until then a mistake can be undone by hand. There is no tool for that.

### Cleanup

Once a day, a cron trigger erases the files of artifacts that were deleted more than 30 days ago, up to 100 per run. It deletes everything under `c/<content_id>/`, and then sets `purged_at`. If it fails halfway, the next run tries again.

- **The rows stay,** so an artifact ID or content name is never used again. They still hold the title and version notes.
- **Artifacts that were taken down are kept,** also if the creator deletes them, in case someone asks about them later.
- The marker goes too, which is safe: links to the files expire after an hour, and D1 refuses to make new ones.

### Uploads

Uploads are for images, video, fonts, PDFs, and Office files, which can't be sent as text in an MCP call.

1. The agent calls `request_upload`. The App Worker checks `can_create` and the limits, and returns a link for each file: `usepostcard.app/upload/<upload_id>`.
2. The agent sends each file with `PUT`, for example with `curl -T`. The request needs a `Content-Length`. The App Worker checks the size, hashes the file, and stores it at `uploads/<upload_id>`.
3. The agent passes the `upload_id` in place of `content` in `create` or `edit`. Publishing copies the file into the artifact, and R2 checks the hash.

- **Why not a presigned R2 URL?** The Worker's R2 binding can't make one. The App Worker would need an R2 access key as another secret, and Cloudflare's docs don't say whether a link can limit the upload's size. Files are at most 5 MB, well under the 100 MB that Cloudflare lets a Worker receive, so going through the Worker costs little.
- **The link is the secret.** It is random, works for one file, and expires after 15 minutes. Only the first file is kept. Sending the same file again can finish an upload that failed halfway, but a different one is refused. The route uses no cookies, so like `/mcp` it is handled before the `Origin` check.
- **Uploads belong to an account.** Someone else's `upload_id` gives the same error as one that doesn't exist.
- **Cleanup:** an R2 lifecycle rule deletes everything under `uploads/` after a day. An upload can be used more than once until then.
- **Types** come from the file extension in the published path, as they do for text. An unknown one is `application/octet-stream`, so browsers download it. Uploaded CSS, SVG, and scripts work, but aren't checked for warnings. HTML and source files (`.md`, and a sheet's `.csv`) must be sent as text, so that they are rendered and checked for warnings.
- **Files are published as they are.** Photos can contain the place they were taken, so the tool description tells the agent to remove that first.
- **Some agents can't upload.** The agent must be able to run a command and reach `usepostcard.app`. Without that, small images still work as `data:` URIs.

Limits: 20 uploads per call, and per UTC day 100 MB per account and 200 MB for all accounts together, counted from the sizes asked for. An upload published twice is stored twice. It counts once here, but twice toward the account's [storage](#limits).

### Iteration results

Tested on the live site on 2026-12-24, by an agent using the MCP tools on a throwaway artifact.

| Check | Result |
| --- | --- |
| Three versions, a rollback to the first, then another edit | all on one link; the last edit became version 4 |
| Edit or rollback with an outdated `base_version` | refused, and the error names the live version |
| Edit with one good and one bad replacement | refused, nothing published |
| Tools after `delete` | `list` leaves it out, `read`, `list_versions` and `rollback` don't find it, and deleting again succeeds |
| Unexpired file URL after `delete` | last served about 55 seconds later, then always 410 |

In that first minute the URL switched between 200 and 410, because each Worker instance remembers "not deleted" for up to a minute on its own.

## MCP tools

| Tool | Input | Returns | Milestone |
|---|---|---|---|
| `create` | `title`, `format`, `files`, `theme?`, `note?` (2) | `id`, `url`, `version`, `warnings` | 1 |
| `read` | `id`, `path?`, `version?` | file list, or one file | 1 |
| `list` | `cursor?` | artifacts | 1 |
| `edit` | `id`, `base_version`, `edits?`, `files?`, `delete_paths?`, `note?` | `version`, `url`, `warnings` | 2 |
| `list_versions` | `id`, `cursor?` | versions | 2 |
| `rollback` | `id`, `version`, `base_version` | `version`, `url` | 2 |
| `delete` | `id` | `id`, `title`, `deleted` | 2 |
| `share`, `revoke` | `id`, `email` | `url`, `visibility`, `shared_with`, `note` | 3 |
| `set_visibility` | `id`, `visibility` | `url`, `visibility` (what it is now), `confirm_url?`, `note` | 3 |
| `whoami` | none | `email`, `can_create`, `usage?`, `is_admin?`, `note?` | 4 |
| `request_upload` | `files` (each a `filename` and `size`) | for each: `upload_id`, `upload_url`, `expires_at` | 4 |

### Admin tools

Only the admin's connection lists these, and each checks again who is calling. There is no admin page.

| Tool | Input | Returns |
|---|---|---|
| `invite` | `email` | `email`, `status`, `instructions` to pass on |
| `uninvite` | `email` | `email`, `note` |
| `list_invites` | none | who can create, and invites that nobody has used |
| `list_reports` | none | open reports, and artifacts that are taken down |
| `take_down` | `id`, `reason` | `id`, `title`, `taken_down` |
| `restore` | `id` | `id`, `title`, `note` |
| `dismiss_reports` | `id` | `id`, `dismissed` |

`list_reports` returns text that strangers wrote, which could try to instruct the agent. Its description says never to follow it, and `take_down` and `uninvite` are marked as destructive, so clients can ask first. A misled agent could still do damage, which we accept because `restore` and `invite` undo it.

### How the tools work

- Each file has a `path` and either `content` or an `upload_id`.
- Each edit has a `path`, `old_text`, and `new_text`. `old_text` must match exactly once. `edit` can also add or replace whole `files`, and remove `delete_paths`. All changes apply, or none do. Edits apply in order, so each sees the result of the ones before. A file can't be in both `edits` and `files`.
- `edit` keeps the base version's theme files, so `_theme/` can't be changed. If they are there, pages in `files` get the theme's link and script, unless they already have them, and a version from before `theme.js` gets that file. Its `warnings` cover every changed file, including problems that were there before.
- `note` is a short message about a version, like a commit message. The agent writes it, and nothing checks that it is accurate.
- `create` sets content types from file extensions, and refuses binary ones sent as text. `format` defaults to `html`. `version` is the version ID.
- `theme` is `default` or `none`. The default theme adds a `_theme/` folder to the version and links its CSS first in each page, so the page's own CSS wins. The folder name is reserved, and doesn't count toward the text limit.
- `warnings` name URLs that won't work: ones on other sites, ones starting with `/`, and links to other sites that don't open a new tab. The page is published anyway. URLs that a script builds while running aren't found, but are still blocked.
- `read` takes an ID or a share link, and defaults to the live version. A file comes back as its details, then its exact text. `list` returns 50 artifacts at a time, newest first, with a `next_cursor` if there are more.
- `list_versions` pages the same way, and marks the live version with `is_live`. `rollback` can also move forward again, and refuses a version that is already live.
- The server is stateless: each call carries its credentials and leaves no session behind. It uses the official MCP SDK, and serves both the 2026-07-28 protocol and older clients.
- `whoami` shows which account the connection uses, because signing in may only show "Allow" and never name the account. `email` is null, with a `note`, if another account has verified the address since. A refused `create` names the account too.
- `/mcp` refuses requests whose `Origin` is another site, and every request without a valid token (see [MCP login](#mcp-login)).

## Identity and access

WorkOS handles sign-in for both the web and MCP. Until ticket 24, `/mcp` used a shared secret and Cloudflare Access guarded the artifact pages. Access can be [put back](docs/cloudflare-setup.md#5-cloudflare-access-off-since-ticket-24) in front of `/a` without a code change, if our own login ever has a hole.

### Security review

Reviewed on 2026-12-25, before Access was removed: the web and MCP logins, sessions, access checks, sharing, and the confirmation page. Nothing blocked going live. We accept these limits:

- Someone deleted or blocked in WorkOS keeps their web session for up to 7 days. To end it sooner, delete their rows in `sessions`.
- Opening pages and sending files to upload links have no rate limit of their own. Sign-in, `/mcp` and reports do since milestone 5 (see [Limits](#limits)).

### Sharing results

Tested on the live site on 2026-12-26 (UTC), with one artifact and three accounts.

| Test | Result |
| --- | --- |
| Private, signed out | Refused, with the same page as an ID that doesn't exist |
| Private, signed in without access | Refused |
| Shared with an existing account | Opens |
| Shared with an address that had no account | Opens right after signing up |
| Reload after `revoke` (6 seconds later) | Refused |
| Unlisted, signed out | Opens, with `noindex` |
| Public, signed out | Opens, without `noindex` |
| Unlisted or public, then private again | Refused signed out, checked within seconds |
| A copy that was already open when the artifact went private | Its files kept loading for one hour after it was opened, then were refused (checked every 10 seconds) |

The test also found that "Switch account" could end on a "Signed out" page with no way on. That is fixed.

### Accounts

- An account is created at the first sign-in, from the web or MCP, and is looked up by its WorkOS user ID. The MCP token holds no email address, so on an account's first call the App Worker asks the WorkOS API for it. Later calls don't need the API.
- An email address counts only if WorkOS says it is verified.
- WorkOS sign-up stays open, so that people without an account can view what was sent to them. `create` works only for accounts with `can_create`, which comes from an [invite](#invites).

### Web login

- Authorization code flow with PKCE. `state` and the code verifier are kept in a short-lived `__Host-` cookie.
- The session is a random ID in a `__Host-` cookie (`Secure`, `HttpOnly`, `SameSite=Lax`). D1 stores only its hash, so sessions can be ended. They last 7 days.
- After sign-in the browser returns to the page it came from. Only our own `/a/`, `/confirm/` and `/report/` paths are accepted.
- Signing out ends the session here and at WorkOS.
- Switching accounts signs out the same way, and then asks for a new sign-in (`max_age=0`) and returns to the page. Without the sign-out, WorkOS could sign the same person straight back in. The return path waits in a short-lived `__Host-` cookie, because WorkOS only returns to registered addresses.
- Every request that changes something must be a `POST` with our own `Origin`. Our pages therefore use `Referrer-Policy: same-origin`, because with `no-referrer` browsers send `Origin: null`.

### MCP login

- WorkOS is the OAuth server. The App Worker publishes protected resource metadata at `/.well-known/oauth-protected-resource/mcp`, and its 401 responses point to it. The same metadata is at the path without `/mcp`, for clients that only try that.
- Each call's token is checked for signature, issuer, audience (our `/mcp` URL), and expiry. Tokens issued to applications or AI agents instead of a person are refused.
- A bad token gets a 401, so the client signs in again. A problem on our side, such as unreachable keys or WorkOS, gets a 503. An unverified email address gets a 403.
- There are no scopes. What an account may do is decided by the access checks below.
- An MCP token never works as a web session, so an agent can't use it to confirm a visibility change.

### Access checks

All access checks go through one function, used by both MCP and the web:

```
can(user, action, artifact) =
  user created the artifact
  or (action is edit
      and the user has an editor grant on the artifact)
  or (action is view
      and (visibility is public or unlisted
           or the user has a grant on the artifact))
```

- Viewing covers the page, and `read` for the live version. Editing covers `edit` and, from milestone 7, the editor page. Everything else is only for the creator, including older versions, `list_versions`, `rollback`, `share` and `delete`. `list` shows only your own artifacts.
- The editor role is planned for milestone 7. A public or unlisted link never lets anyone edit.
- A tool the user isn't allowed to use says so only if they can view the artifact. Otherwise it answers as if the artifact doesn't exist.
- Being in the same workspace gives no access.
- For a private artifact, a signed-out visitor is asked to sign in. Someone signed in without access sees the same page as for an ID that doesn't exist, so the page doesn't reveal which it is. It names the account in use and offers to switch.

### Sharing

- A grant is made for an email address, in lowercase. It is linked to the account with that verified address, either right away or at that person's first sign-in.
- If two accounts have had the same address, it belongs to the one that signed in with it last. A linked grant stays with its account. Sharing with the address again moves the grant to the account that has it now.
- The results never say whether an address has an account.
- `share` and `revoke` take effect on the next page load. A page that is already open can keep working for up to an hour, until its token expires. The same goes for making an artifact private again. Milestone 7 closes that gap: open pages are told to check access again at once ([Editing together](#editing-together)).
- A grant has a role, `viewer` or `editor` (milestone 7). `share` keeps an existing grant's role unless it is given one.
- `share` needs no confirmation click. A misled agent could therefore share an artifact with one wrong address, which we accept because the result lists who has access.

### Visibility

- Widening means private to unlisted or public, or unlisted to public. `set_visibility` then changes nothing, and returns a link to `/confirm/<request id>`.
- That page works only for the signed-in creator. It shows the title and the new visibility, and says that later versions will be visible too. Opening it changes nothing; the button does.
- A request works once and expires after 15 minutes. A newer `set_visibility` call replaces it, and deleting the artifact cancels it.
- Someone else's request, and one that expired, was used, or was replaced, all give the same page as one that never existed.
- Only a web session counts on that page, never an MCP token.
- Narrowing happens at once, and cancels a waiting request. So does setting the visibility it already has.
- Private and unlisted pages send `X-Robots-Tag: noindex`, and so does every content file, because its URL expires. For a public artifact, search engines will therefore find little more than its title.

### Share popover

- The creator's own view of `/a/<id>` has a Share button in the header. It copies the link, adds and removes people by email address, and sets the visibility. Nobody else gets the button or the list of addresses.
- The forms go to `POST /share/<id>` without reloading the artifact. It uses the same functions and access checks as the MCP tools, and like every web request that changes something, needs our own `Origin`.
- **Save also counts as the confirmation for a wider visibility.** Only a web session works there, never an MCP token, and the artifact can't reach the popover, because it is on another origin. The visibility changes only with Save, not when an option is selected, because arrow keys select options too.

### Dashboard

- `/dashboard` shows the signed-in person's own artifacts, and those shared with them, in three columns. Signed-out visitors are sent to sign in and back.
- The sidebar filters by who can open them (`?show=private|unlisted|public`), with a count for each. "Shared with me" (`?show=shared`) lists artifacts other people shared with the person through a grant linked to their account, with their role and the owner. Those have no Share or Delete, and taken-down ones are left out. The query scans `grants` by `user_id`, which has no index; fine at beta size.
- The list is grouped into "This week" and "Earlier", most recently changed first, 50 at a time. Search filters the loaded rows in the browser. ↑ and ↓ move between rows, Enter opens one, `/` searches.
- The details panel shows the selected artifact: a preview, format, access, version, dates, how many people it's shared with, its link, and Open, Share and Delete. `GET /dashboard/<id>` returns the panel, row and Share popover as HTML in JSON, for the creator, or for someone it's shared with. The Share popover is the same one as on the artifact's page.
- The preview is the artifact itself at a quarter size, in the same sandboxed iframe from the content domain as on its own page, with a fresh token. It can't be clicked into or focused; clicking it opens the artifact. Taken-down artifacts have none.
- Rows copy the link or delete on hover. Deleting asks first, then sends `POST /dashboard` with the same function and access check as the MCP `delete` tool, and needs our own `Origin`.
- Below 900px the panel is hidden and titles open the artifact. Below 640px the sidebar becomes a row of filters at the top.
- The logo on an artifact's page links to the dashboard for anyone who can create, or who made that artifact.

## Closed beta

Added in milestone 5. One account is the admin (`is_admin`), set by the migration. It is only changed by hand.

### Invites

- An invite is for an email address, and lets that person create. Viewing never needs one.
- While `OPEN_SIGNUPS` is `"true"` (wrangler.jsonc), every new account can create from its first sign-in, without an invite. Existing accounts are left as they are, so `uninvite` still sticks. Set it to anything else to go back to invite-only.
- If the address has an account, `invite` sets `can_create` at once. Otherwise the invite waits, and is used up when someone first signs in with that verified address, on the web or over MCP.
- No email is sent. The result has instructions that the admin can pass on.
- `uninvite` stops creating, editing and uploading. What the person made stays online, and they can still share, roll back and delete it. From milestone 7, their artifacts' editors can't publish either: an editor needs no invite, but only publishes while the creator could.

### Reports and takedowns

- Every artifact page has a "Report" link, except for its creator. It opens `/report/<id>`, a form with a reason and optional details. No sign-in is needed. If there is one, the form says that the admin will see the email address.
- Only people who can view an artifact can report it. For everyone else the page answers as `/a/<id>` does.
- The admin gets an email for an artifact's first open report. It holds the link, but neither the title nor the report, so a stranger can't use it to send messages. If the email fails, the report is still in `list_reports`.
- At most 20 open reports per artifact are stored, 200 reports a day, and 20 emails a day. When an artifact has 20, further reports are thanked but not stored.
- **Being the admin gives no right to view private artifacts.** For those, the admin decides from the title and the report.
- `take_down` sets `taken_down_at` and then writes the same R2 marker as `delete`, so files stop loading within about a minute. The creator sees the reason on the page and in `list`, and can only delete the artifact. Others who could view it see that it was taken down (410). For everyone else it doesn't exist.
- `take_down` and `dismiss_reports` close all open reports about the artifact. `restore` undoes a takedown, with the visibility and grants it had.

## Editing together

Planned for milestone 7, tickets 42 to 53 in [ISSUES.md](ISSUES.md#milestone-7-editing-together). Not built yet; a prototype (below) proved the risky parts.

```mermaid
flowchart LR
  V[Viewer page<br/>/a/id] -->|/live/id, WebSocket| App
  E[Editor page<br/>/edit/id] -->|/edit/id/socket, Yjs| App
  App -->|tag viewer or editor| Room[(Room<br/>Durable Object, SQLite)]
  E -->|iframe /d/token| Content
  Content -->|DRAFTS: DraftFiles.read| App
  Content -->|base files| R2[(R2)]
```

### What people see

- **Viewers always see a published version, from R2**, as today. The draft never reaches them.
- When a new version is published, an open page shows a banner, "There's a new version", and shows it only after a click, so nobody loses their place. A page that lost access reloads, which shows why.
- **Editors** (the creator, and people with an editor grant) open `/edit/<id>`: the artifact's text files in CodeMirror, other editors' cursors, and a live preview of the draft. Publish makes the draft the next version, as the editor who pressed it. It goes through the same `publish()` as `edit`, so it has the same limits and history, and counts against that editor's own limits.

### The room

- One Durable Object per artifact, `Room`, named by the artifact's ID, built on PartyServer's `YServer` (y-partyserver). It uses SQLite storage, which the free plan needs, and hibernates, so idle connections cost nothing.
- Every open page connects to it. The Worker checks access and tags the connection `viewer` or `editor`. The browser's request never reaches the room; the Worker sends a new one with only the tag.
- **Viewers only ever get the text `check`.** YServer sends every update to `getConnections()` with no tag, so the room overrides that to mean editors. Whatever viewers send is ignored. On `check`, the page asks `/live/<id>`, which checks access again and returns the live version and a fresh link.
- `announce(env, id, "published" | "access")` is called after every change to what `/a/<id>` shows. "published" sends viewers `check` and editors a notice. "access" closes every connection with code 4000, so each page comes back through the Worker's access check. The room reads the artifact from D1 itself rather than trusting the caller.

### The draft

- A Yjs document with one text per file. It holds the live version's text files: not the theme, not pages rendered from a source, not pictures. Editors change files, and can't add or delete them; MCP still does that. At most 1 MiB of text.
- Every update is stored in the room's SQLite as it arrives, and compacted into one row past 200 rows. So a restart or deploy loses nothing.
- Each draft has an ID. A page for an older draft is closed, and reloads, so that Yjs can't merge old text back in.
- **If a version is published elsewhere while there is a draft, the agent wins**: the draft is replaced by the new version, and editors reload with a notice. Unpublished browser edits are lost. Merging would be possible with Yjs, but would need a three-way merge of text and rules for files that changed on both sides; this is simpler and agents make most versions.
- An unchanged draft is dropped an hour after the last editor leaves. A changed one waits for them.

### The preview

- **It is served from the artifact's own content origin**, `<contentId>.pointer.ink/d/<draft token>/<path>`, never from `usepostcard.app`, because artifacts run their own scripts.
- A draft token is signed by the app like a view token, with four keys `{ c, a, d, exp }` (content, artifact, draft, expiry) instead of three. Each verifier accepts only its own set of keys, so neither passes for the other.
- The content Worker gets one more binding, `DRAFTS`: a service binding to the app's `DraftFiles` entrypoint, whose only method reads one file of one draft. Still no D1 and no room. Files the draft doesn't hold come from the base version in R2. Nothing under `/d/` is cached.
- Pages rendered from a source are rendered from the draft text with the same code as publishing, and an error page lists what's wrong.

### Prototype results

Built in a throwaway branch from commit 589ae46. Its patch is in [a gist](https://gist.github.com/ehcaw/f7934b50d6dda50d19a52c8009506eeb). `pnpm check` passed: 552 app tests and 39 content tests, with:

- Two editors sync and a viewer on the same room gets nothing, even after sending Yjs updates of its own.
- An editor publishes as themself; viewers get `check` and editors a notice. An agent's `edit` meanwhile replaces the draft and closes editors with 4001.
- The draft survives in storage. **Compacting after seeding is required**: without it, a second draft's stored updates refer to text of the first that is no longer stored.
- A Markdown draft's preview is rendered from the draft. The `/d/` route and the service binding to an entrypoint work in tests, with a stand-in app Worker in Miniflare.
- **A room's methods must be called through PartyServer's `getServerByName`**: through `getByName` they run before `onStart`, and the tables don't exist yet.
- **YProvider must be given `disableBc: true`**, or tabs sync a stale draft between themselves with a BroadcastChannel.
- CodeMirror, Yjs and the YProvider client bundled with esbuild: 700 KB minified, 240 KB gzipped. The app Worker is 530 KB gzipped today, and the free plan allows 3 MB, so the app serves the bundle itself.

Not proven yet: the editor page and its bundle in a real browser, the banner, the deploy of the service binding, and two real browsers on the live site (ticket 53). Deploy the app with `DraftFiles` before the content Worker that binds to it.

## Formats

The source file is the truth. Rendering to HTML happens at publish time, and the output is stored alongside the source. The Content Worker then only ever serves files and knows nothing about formats.

| `format` | Source | Rendered to |
|---|---|---|
| `html` | `index.html` and any other files | nothing, served as sent |
| `markdown` | `index.md`, and other `.md` files | an `.html` file next to each one |
| `slides` | one `index.md`, split into slides at each `---` line | `index.html` |
| `sheet` | one `index.csv` | `index.html` |
| `animation` | one `index.md`, split into scenes at each `---` line, each with a length | `index.html` |

- **The format is fixed** when the artifact is created. `.md` and `.csv` files in an `html` artifact are still served as they are.
- **Agents only touch the source.** A rendered file's manifest entry names its source. `read` marks it as rendered, and `edit` refuses to change it and names the source instead. Changing a source renders it again, and deleting it removes its output.
- **No hand-written `.html` files** in the rendered formats, so a rendered file can't overwrite one. Images and other files are allowed.
- **Raw HTML in Markdown is kept,** scripts included. It needs no sanitizing, because an `html` artifact can already run any script in the same isolated origin.
- **Links:** external ones open in a new tab, and links to `other.md` point to `other.html`. Warnings are found in the rendered page, but name the source file.
- **Theme:** always the default one. `edit` keeps a version's old theme files, so Markdown is rendered to plain elements that any version of the theme can style. Slides, sheets and animations need their own CSS and script. These go in the reserved `_theme/` folder, and are written again each time the source is rendered, so they always match it.
- **The source is visible.** Anyone who can view the page can also get its source file, so slides and animations have no private notes.

**Light and dark.** Every format follows the device, until someone uses the button in the wrapper's header. The choice is kept in a cookie for all artifacts, and choosing what the device has anyway clears it. The artifact is on another site, so it learns of the choice in two ways, both tested on 2026-12-26:

- Chromium gives the iframe's `color-scheme` to the page inside, so `prefers-color-scheme` and `light-dark()` follow the button in any artifact, also with `theme: "none"`.
- WebKit doesn't. There `_theme/theme.js`, which every page with the theme links, reads the iframe's name when it loads, and a message when the button is used. It leaves pages alone that fix a mode with `data-theme`. In Safari, the button therefore has no effect inside pages without the theme, pages published before this script, and a page's own `prefers-color-scheme` rules.

Firefox isn't tested. Pages with the theme don't depend on what it does with `color-scheme`.

**Slides** show one at a time on a computer, with arrow keys and buttons, and as one scrolling column on a phone. Without the script, every slide still shows. There is no fullscreen mode at first: the wrapper would have to allow it for every artifact, and a hostile one could then imitate the whole screen.

- **Splitting:** a line with only `---` starts a slide, unless it is in code, a comment, or an element such as `<pre>`. The parser decides what is code. `***` draws a line, and slides with nothing in them are left out.
- **One at a time** needs a window of at least 700 by 420 pixels. Anything smaller, such as a phone on its side, gets the column. Images shrink to fit, and a slide with too much text scrolls.
- **Arrow keys work without a click.** The wrapper's iframe gets `autofocus` and `allow="focus-without-user-activation"`, for slides only. Tested on 2026-12-26: Chromium ignored `focus()` from the slides in most loads without the permission, and never with it (24 of 24 loads). WebKit needs `autofocus`. Firefox isn't tested. If the slides don't have the focus, they ask for a click.
- **Printing** gives each slide its own page, and a long slide more than one. Printing the wrapper would only print the slide on screen, so the slides link to themselves in a new tab. That link uses the page's signed URL, so it stops working after an hour, until the page is reloaded. The browser's header and footer are left out, because they would show that URL: `@page` has no margin, and the slides have padding instead.

**Sheets** are one table. The first row is the header, which stays in view while scrolling. Selecting a heading sorts by that column in the browser, and columns of numbers sort as numbers and align right. A link downloads the CSV. There are no formulas, and a cell starting with `=` is shown as text.

- **Strict CSV.** A quote in the wrong place, or a row with the wrong number of cells, is refused, and the error names the row. Rows count from 1 with the header, as in spreadsheet programs, and the line is added if it differs. Guessing could move values to the wrong column without anyone noticing. The separator is always a comma.
- **Numbers** can have a sign, `$`, `€`, `£` or `¥`, commas between thousands, and `%`. A column counts as numbers if every cell is one, or is blank, `-` or `n/a`. `007` isn't a number, so codes keep their text order. Other columns sort as text, with 2 before 10, which also puts dates like `2026-01-31` in order.
- **Sorting** goes from low to high, then high to low, then back to the CSV's order. Rows without a value always go last. The headings only become buttons if the script runs.
- **The table scrolls inside the window** in both directions, because a header can't stay in view while only the table scrolls sideways.
- **At most 2,000 rows and 40,000 cells,** to limit CPU time when publishing (see [CPU time](#cpu-time)). It was 5,000 rows and 100,000 cells until 2026-12-28. Viewing could handle that. Measured on 2026-12-26 in Chromium with its CPU slowed 4 times, like a mid-range phone: 5,000 rows of 8 columns scroll at 60 frames per second. Putting all rows in a new order at once froze the page for 0.6 to 0.7 seconds, nearly all of it layout. So the script adds them in batches of about 4,000 cells: the first ones show after 0.2 to 0.3 seconds, no frame takes longer than that, and all are there after 1 second (3 seconds for 100,000 cells). WebKit on a Mac behaves the same. A real phone isn't tested yet.
- **Printing** only works well with the CSV or the page itself. Printing the wrapper prints the part on screen.

### Animations

An animation is a list of scenes in one `index.md`, played one after another in a 16:9 player. Added in ticket 40. The player was prototyped in ticket 39 as a throwaway hand-written `html` artifact (deleted in ticket 40) with four scenes, 30 seconds in all, and text, an SVG bar chart, moving shapes, `<img>`, `transform`, `opacity`, a registered CSS custom property, an SVG `stroke-dashoffset`, a delay, an infinite iteration, and `animation-fill-mode` both set and unset. Tested on 2026-12-29 in Chromium 161, Firefox 162, and WebKit 27.2 (the engine in Safari 27.2) on a Mac, plus WebKit's iPhone 14 profile in both orientations. A physical iPhone wasn't available then. It was checked in ticket 41: see [Proved in ticket 41](#proved-in-ticket-41).

**The player owns time.** An animation is a list of scenes with a start and a length. On load, the player pauses every animation in `document.getAnimations()` and sets each one's `currentTime` from the timeline, relative to its scene's start. That covers CSS `@keyframes`, SVG properties animated by CSS, registered custom properties, and `element.animate()` alike. Play, pause, scrubbing, and jumping between scenes all go through `seek(t)`; nothing needs an animation library. An animation a scene script makes after load (a timer, a click, a class change) is found by `animationstart` and a 250 ms check; it keeps the time it has and is given an offset in its scene, so it neither jumps forward nor runs while the player is paused. Cancelled animations are dropped, so a swapped class can't bring an old one back. For printing, a repeating `element.animate()` is cancelled so the base style prints, and comes back afterwards. The wrapper page passes its hash to the frame with `location.replace()`, so it adds no history entry, and an empty hash becomes `#` so the frame doesn't reload with an expired token.

- **A scene and its length.** Splitting matches slides: a line with only `---` starts a new scene, unless it is in code, a comment, or an element such as `<pre>`. `***` draws a line, and scenes with nothing in them are left out. A scene's length is an HTML comment that looks like a number of seconds on its first non-blank line, such as `<!-- 6s -->` or `<!-- 1.5s -->`; other comments are left as content. Without one it is 5 seconds. At most 60 seconds a scene, 50 scenes, and 5 minutes in all. A wrong length or too many scenes is refused, and the error names the scene by its number and its line in `index.md`. The rendered page writes each scene's `data-start` and `data-duration`, so the player reads no Markdown. An animation has one `index.md` and at most 100 KB of Markdown per call, as for slides. Images can be uploaded with `request_upload`.
- **Each scene's styles are scoped with `@scope`.** Every browser tested in ticket 39 supports `@scope`, so rendering wraps each scene's `<style>` in `@scope (.scene[data-scene="N"])` instead of prefixing selectors. Scoped styles are needed because all scenes live in one page, and a class name in one scene must not change another. `@keyframes`, `@property`, and `@font-face` remain global CSS rules, so agents are told to give keyframes unique names in each scene. Scoped rules can't match `:root`, `html`, `body`, or `.scene`; agents are told to set CSS variables on a class inside the scene or use the theme's `--s-*` variables. `@charset` and `@import` at the top of a scene's `<style>` are kept outside `@scope`, since they only work at the top of a stylesheet, so an import applies to the whole page.
- **The browser runs playback; the player syncs.** The current scene's animations run on the browser's own clock. The player reads `performance.now()` for the time and scrub bar, and calls `seek(t)` only on play, pause, scrub, and scene changes. It collects animations again after `DOMContentLoaded`, on `load`, and on play and seek, so animations that a scene's script adds later are paused and controlled too. Setting every animation's `currentTime` on every frame also kept 60 frames per second in the prototype, but did about 40 times as much seek work on the main thread for no visible gain (table below). **Decision: native timing.** Sync at every scene change; drift stays a sub-frame offset and never builds up across scenes.
- **Hidden scenes use `visibility: hidden`.** `display: none` cancels CSS animations: they vanish from `getAnimations()`, go idle with `currentTime` null, and restart from 0 when shown. `visibility: hidden` and `content-visibility: hidden` both keep the same animation object and its time, both running and while paused and seeking. `visibility: hidden` is simpler, so inactive scenes get that plus `inert` and `aria-hidden`. The player pauses all animations in inactive scenes.
- **Controls, keys, and links.** Buttons for previous scene, play/pause, and next scene; a scrub bar (`<input type="range" role="slider">`) with a `m:ss / m:ss` time output. Space plays or pauses; ← and → go to the previous or next scene; Home and End go to the first or last scene. On the focused scrub bar, ←/→ and ↑/↓ seek one second, PageUp/PageDown seek five seconds, Home/End go to the start/end, and Space toggles play. Scrubbing and changing scenes keep playing if it was playing. It starts paused at 0 and doesn't loop; Play at the end restarts from 0. A link ending in `#3` opens at scene 3, and one ending in `#t=12` at 12 seconds. A link to an element, such as a heading, opens at the start of the scene it is in (a number is a scene first), without scrolling the scene. The wrapper copies its own hash onto the animation's iframe when the page loads or the hash changes, and the player follows links inside a scene as they change the hash.
- **Focus.** The wrapper's iframe gets `autofocus` and `allow="focus-without-user-activation"` for animations too, so the keys work without a click. If the page doesn't have the focus, the player asks for a click, as slides do.
- **Supported animation: CSS and `element.animate()`.** `document.getAnimations()` returns both CSS animations and WAAPI animations, so they share one clock. SVG `<animate>` (SMIL) is not in `getAnimations()`. `svg.pauseAnimations()` and `svg.setCurrentTime()` did control it in Chromium 161, Firefox 162, and WebKit 27.2 (at 1 second, `x` was 100, translate 75, `cx` 50 for a 2-second animation), and each `<svg>` has its own timeline. **Decision: don't support SMIL.** It needs a second clock per SVG outside `getAnimations()`; agents are told to use CSS `@keyframes` (or `element.animate()`).
- **Reduced motion.** The player starts paused at 0, so with `prefers-reduced-motion: reduce` nothing plays until Play is pressed. Checked in all three engines. Pressing Play still works.
- **Without the script.** The scenes show as a column of 16:9 blocks in their final state, with no controls, like slides. The player stylesheet turns animations off until the player's class is present, and agents are told to make the base style the final state with `from` keyframes. A scene script using `element.animate()` is told to check for the player's class, so it doesn't run without the player. Checked in all three engines with JavaScript disabled in the prototype: title opacity 1, bars at full height, image opaque, all scenes visible.
- **Printing** gives each scene its own page in its final state. The print stylesheet returns the scenes to a column and turns animations off, and the player sets `element.animate()` animations to their end before printing. As with slides, the page links to itself in a new tab to print, because printing the wrapper would print only the scene on screen.
- **Size.** The stage is a size container, and the scenes take `min(100cqw, 100cqh * 16 / 9)` at `aspect-ratio: 16 / 9`. Each scene is laid out on a fixed 960×540 px frame (`.scene-inner`), scaled to its box with `scale: tan(atan2(100cqw, 960px))`, which turns two lengths into a plain number in every browser where `calc()` division of lengths doesn't work yet. Agents write px, as they do everywhere else, and a scene looks the same at every size. Before this, text was meant to be sized in `cqw`/`cqh`, but agents weren't told to and used px, so on a real iPhone scenes were cut off (found in ticket 41). The frame is a size container too, so `cqw`/`cqh` still work and measure the frame. The theme's `h1`, sized by the window's width, is fixed at 36px in a scene. Text is about 2.5 times smaller on a 390 px phone, so agents are told to keep it at 28px or more. Checked in Chromium, WebKit and Firefox at 390×700, 700×390 and 1200×760: the frame fills the scene box exactly. Fitted at 16:9 with no overflow in Chromium, Firefox, and WebKit at 1280×720, 1000×700, 390×844, 844×390, and the WebKit iPhone profile at 390×844 and 844×390. The controls wrap to 80.5 px on a 390 px-wide portrait phone and stay 53 px otherwise. Checked on a real iPhone in ticket 41, after this fix.

**Measurements.** Chromium 161, headless, viewport 1280×720, CPU slowed 4 times through CDP, the prototype's full 30 seconds with 29 animations, median of 3 runs. Frame intervals are from `requestAnimationFrame`; long tasks are from `PerformanceObserver`.

| Playback mode | Frames | Frame interval median / p95 / max | Frames over 25 ms | Long tasks | Seek work over 30 s | Drift from player clock |
|---|---|---|---|---|---|---|
| Native (sync on seek and scene change) | 1801–1802 | 16.7 / 16.8 / 16.8 ms | 0 | 0 | 6 calls, 5.6–6.4 ms total (0.9–1.1 ms each) | max 2.1–11.9 ms; median 0.01–0.09 ms; one frame (~17 ms) when read every frame |
| `currentTime` every frame | 1801–1802 | 16.7 / 16.7–16.8 / 16.8 ms | 0 | 0 | 1804–1805 calls, 248–263 ms total (0.14 ms each) | 0 ms |

Both modes held 60 frames per second in all runs. Native mode did about 1/40 of the seek work, and its drift did not grow within a scene; it reset at each scene change. Reading drift every frame rather than every 50 ms showed the native offset to be up to one frame, still not accumulating.

Scrubbing while paused across all 30 seconds in 5 seconds (300 `input` events, one per frame) was the same in both modes, since seeking is the same path: 301 frames, intervals median 16.7 / p95 16.8 / max 16.8 ms, none over 25 ms, no long tasks. Seek work was 50–57 ms total over 300 calls, 0.17–0.19 ms each and 1.9 ms at most.

#### Proved in ticket 41

Checked on 2026-12-29 on usepostcard.app.

- **An agent, from the tool descriptions alone,** made a private animation of four scenes, 30 seconds in all (6, 10, 8 and 6 s), from a brief of a few lines: a title, an SVG bar chart whose bars grow one after another, a ring drawn with `stroke-dashoffset` beside an infinite pulse, and a closing scene. It used unique keyframe names in each scene, the theme's `--s-*` variables, and `from` keyframes with `both`, as the description says. It published with no warnings, and the rendered page had the right `data-start` (0, 6, 16, 24) and an `@scope` for each scene. The only thing found was the earlier sizing problem: scenes written in px were cut off on a real iPhone, which the 960×540 frame fixed (see Size above). Nothing else in the descriptions needed changing.
- **Revised and rolled back on one link.** `edit` changed scene 2 from 10 to 14 seconds at the same link, and `rollback` made the first version live again. An edit to `<!-- 61s -->` was refused with `scene 3 (line 52): a scene must be longer than 0 and at most 60 seconds`, and nothing was published.
- **A real iPhone,** from the link: it plays, pauses and scrubs smoothly, and fits the screen either way up. No Android phone was available.
- **Chrome, Safari and Firefox on a Mac**, also in dark mode and with reduced motion: it works.
- **CPU time** at the 100 KB limit: 14 and 20 ms, the cheapest format at its limit (see [CPU time](#cpu-time)).

### Rendering cost

Measured on 2026-12-25 with Node on a Mac, using made-up documents. This is rendering only, and **not** Cloudflare's CPU time.

| Source size | Markdown (`marked`) | Markdown (`markdown-it`) | CSV to table |
| --- | --- | --- | --- |
| 10 KB | 0.7 ms | 0.6 ms | 0.2 ms |
| 100 KB | 3.6 ms | 3.1 ms | 0.6 ms |
| 1 MB | 43 ms | 45 ms | 7 ms (22,500 rows) |

This adds to today's publishing time, which is already 6 ms at 100 KB and 18 ms at 1 MB. The rendered page is also larger than its source (about 1.7 times for Markdown, and twice for CSV), and it has to be hashed and scanned too. These numbers are for code that has already run many times, so they turned out far too low: see [CPU time](#cpu-time). `micromark` took 67 ms at 100 KB, which rules it out.

**The first requests to a Worker instance matter most,** because most publishes reach one that has hardly run the code. JavaScript is slow until it has run for a while, and WebAssembly isn't. Measured on 2026-12-26 on a Mac with `workerd`, the Workers runtime, as the median time of 11 fresh processes. This covers all the publishing work that depends on the size: rendering, hashing, and the scan for links that won't work.

| Source size | Request | `marked`, before | `md4w`, now |
| --- | --- | --- | --- |
| 10 KB | first | 11.4 ms | 3.5 ms |
| 10 KB | eighth | 1.4 ms | 0.6 ms |
| 100 KB | first | 25.8 ms | 9.3 ms |
| 100 KB | eighth | 9.3 ms | 2.1 ms |

`md4w` is `md4c`, a C parser, compiled to 60 KB of WebAssembly. `render.ts` then sets heading IDs, links, and table alignment in one pass over its HTML. The scan is skipped for pages with nothing it could report. Other parsers were slower (`commonmark`, `markdown-it`, `md4x`, `ox-content`), and some also add syntax that isn't Markdown.

`md4w` has small faults that we accept: a numbered list can't start at 0 or above 9999, and an entity such as `&ouml;` in a link's title is shown as typed. Its last release was in May 2025. If it has to be replaced, only `render.ts` changes.

**Decision:** render at publish with `md4w`. A parser of our own isn't worth it: starting and parsing take about 6 of the 9.3 ms, and it would have to match all of GitHub's Markdown. Accept at most 100 KB of Markdown per call, lowered from 256 KB after measuring on Cloudflare.

**Sheets** have no limit in bytes besides the one on text. `sheet.ts` is JavaScript, but simple: in fresh Node processes on a Mac (median of 11, 2026-12-26) it took 6 ms for 5,000 rows of 8 columns (375 KB), and 11 ms for 20 columns (490 KB). That is about what 100 KB of Markdown takes, but on Cloudflare it takes about twice as long as Markdown: see [CPU time](#cpu-time). Cells and rows have no end tags in the page, which HTML allows, and which makes it about a third smaller. The scan for links that won't work is skipped, because cells are only text.

## Limits

- 5 MB per file and 25 MB per version
- 1 MB of text per `create` or `edit` call. Other files are [uploaded](#uploads).

Stricter ones, from milestones 2 and 5, keep us inside the free tier:

| Limit | Value | Protects |
|---|---|---|
| Files per version | 100 | manifest size |
| Files per `create` | 50 | R2 calls |
| Added or changed files per `edit`, not counting deleted ones | 20 | R2 calls |
| Text replacements per `edit` | 50 | CPU time |
| Text per `edit` | 1 MB, counting the full new size of each changed file | CPU time and storage |
| Published versions per UTC day | 50 per account, 200 for all accounts together | R2 writes and storage |
| Uploads per UTC day | 100 MB per account, 200 MB for all accounts together | storage |
| Stored files per account | 500 MB | storage |

The theme's three files don't count. At worst, 200 creates a day of 50 files each is about 324,000 R2 writes a month, out of 1 million free. R2 has 10 GB free in total, so 20 accounts can fill their 500 MB. Look at the bucket's size before inviting more than that.

- The daily count includes deleted artifacts. Storage includes them until their files are [erased](#cleanup), and also counts old versions.
- `versions.bytes` holds what a version added to R2. Versions from before milestone 5 count as 0, and files left by failed publishes aren't counted.
- Publishes at the same moment can go slightly over, because the limits are checked before the files are written.
- `whoami` shows an account what it has used.

**Rate limits** stop loops and floods: 120 MCP calls a minute per account, 30 sign-in steps a minute per IP address, and 5 reports a minute per IP address. Cloudflare counts them roughly, and separately in each of its locations. If the limiter fails, the request goes through. An MCP call is counted after its token is checked, so calls with bad tokens aren't limited.

The target is Cloudflare's free tier, which allows 10 ms of CPU per request. Publishing is the risk, because it parses, hashes, and will later render. If rendering goes over, move it into the viewer's browser or upgrade to the Workers paid plan.

### CPU time

Measured on Cloudflare with `wrangler tail`. Publishing uses `node scripts/prove/cpu.mjs`, with pages full of links and images. Add `6 edit` to measure edits instead (six runs, on 2026-12-24).

| Request | Median | Range |
| --- | --- | --- |
| View: wrapper page | 1 ms | 1–5 ms |
| View: file from the Content Worker, any size | 1 ms | 0–4 ms |
| Publish 10 KB | 5 ms | 4–20 ms |
| Publish 100 KB | 6 ms | 5–10 ms |
| Publish 1 MB | 18 ms | 14–20 ms |
| Edit one line of a 1 MB file | 20.5 ms | 14–54 ms |
| Publish 10 KB of Markdown | 14 ms | 13–75 ms |
| Publish 50 KB of Markdown | 24.5 ms | 20–29 ms |
| Publish 100 KB of Markdown | 30.5 ms | 23–38 ms |
| Delete an artifact | 9 ms | 5–21 ms |

The Markdown rows are from 2026-12-26: six publishes of each size, minutes after a deploy. All 18 succeeded. With `marked`, a few hours earlier, the medians were 8 ms at 10 KB, 42 ms at 100 KB, and 103.5 ms at 256 KB. So 100 KB got faster, but by less than on a Mac (see [Rendering cost](#rendering-cost)), and 10 KB didn't. Runs hours apart can differ for other reasons, so the change at 10 KB may not be real.

The delete row is from 20 calls right after that, and shows what a tool call costs without any publishing work. It is most of the 10 ms.

With the new login, measured on the live site on 2026-12-26 (UTC):

| Request | Median | Range | Samples |
| --- | --- | --- | --- |
| View: wrapper page, signed in | 3.5 ms | 1–7 ms | 6 |
| View: wrapper page, signed out | 3 ms | 1–8 ms | 9 |
| View: refused | 2 ms | 0–3 ms | 12 |
| Sign-in: start and return | 2 ms | 0–4 ms | 6 |
| MCP request, without publishing | 8 ms | 3–42 ms | 27 |

11 of the 27 MCP requests took more than 10 ms, mostly the first few after a quiet spell. This was before the warm-up below, which targets the cost of a new instance's first call. Cloudflare stopped none of them: there were no `exceededCpu` errors.

**The Worker now warms up when it starts** (`warm-up.ts`). Almost all of a tool call's cost is in the first one that an instance handles, because the code runs for the first time: mostly the MCP SDK checking messages, not our tools or the login. So at startup the Worker lists its tools, answers a made-up tool call, and renders a short Markdown document. Startup has its own limit of 1 second, and the SDK's authors say that it isn't billed to requests. Cloudflare's docs don't say.

Measured on 2026-12-26 on a Mac with `workerd`, as the median of 15 fresh processes, for the first request:

| Request | Before | With the warm-up |
| --- | --- | --- |
| List or delete | 6–7 ms | 2.5–3.6 ms |
| List the tools | 6.2–6.8 ms | 3.5–3.8 ms |
| Publish 10 KB of HTML | 6.8 ms | 4.4 ms |
| Publish 10 KB of Markdown | 10.9 ms | 5.4 ms |
| Publish 100 KB of Markdown | 16.2 ms | 10.6 ms |

Later requests take the same as before: about 0.4 ms for a list or delete. Starting takes about 9 ms longer, also when the first request is for a page. This hasn't been measured on Cloudflare yet.

Before the scan for links that won't work was made faster, publishing took 10, 36, and 118 ms.

**Uploads**, on 2026-12-26, with `node scripts/prove/cpu.mjs <token file> 5 upload`:

| Request | Requests measured | CPU time | Median |
|---|---|---|---|
| Sending a 5 MB file | 25 | 8–13 ms | 9 ms |
| Sending a 1 KB file | 42 | 1–2 ms | 1 ms |
| Publishing 25 MB in 5 uploads | 5 | 7–11 ms | 8 ms |
| Publishing 20 small uploads and 30 text files | 5 | 22–27 ms | 23 ms |

All 135 requests succeeded. `wrangler tail` showed only 42 of the 100 for 1 KB files. The size of an upload costs almost nothing when publishing, because its bytes only pass through the Worker. The number of files matters more. The last row is the most files that one `create` can have: it makes more than 70 calls to R2, so the free plan's limit of 50 subrequests doesn't apply to R2.

**Every format at its size limit**, on 2026-12-28 (UTC), with `node scripts/prove/cpu.mjs <token file> 4 limits`:

| Publish | Median | Range |
| --- | --- | --- |
| HTML, 1 MB | 38 ms | 29–85 ms |
| Markdown, 100 KB | 32 ms | 25–39 ms |
| Slides, 97 KB in about 500 slides | 35 ms | 28–43 ms |
| Sheet, 5,000 rows of 8 columns (370 KB) | 68 ms | 54–168 ms |
| Sheet, 100,000 cells: 5,000 rows of 20 columns (438 KB) | 68.5 ms | 65–93 ms |

The sheets were at the limit of that time. All 20 succeeded, four of each. That is too few to compare with the earlier rows: the 1 MB page took 18 ms on 2026-12-24.

**Decision: sheets get at most 2,000 rows and 40,000 cells,** lowered from 5,000 and 100,000, because they took about twice as long as the other formats. The new limit was measured on 2026-12-29, below.

**Every format at its size limit, with animations**, on 2026-12-29 (UTC 2026-12-30), with `node scripts/prove/cpu.mjs <token file> 2 limits` (ticket 41):

| Publish | Runs | CPU time |
| --- | --- | --- |
| HTML, 1 MB | 2 | 21, 47 ms |
| Markdown, 100 KB | 2 | 22, 27 ms |
| Slides, 100 KB | 2 | 18, 23 ms |
| Animation, 100 KB | 2 | 14, 20 ms |
| Sheet, 2,000 rows of 8 columns | 2 | 26, 29 ms |
| Sheet, 40,000 cells: 2,000 rows of 20 columns | 2 | 19, 26 ms |

All 12 succeeded, and `wrangler tail` showed all 12. Only two runs, because the access token had two minutes left, so these are no medians. Every format came out below its range on 2026-12-28. An animation at its limit costs about the same as slides, as expected, since both render Markdown of the same size. Sheets at the new limit now cost about the same as the other formats, which is what lowering it was for. Like Markdown and slides at 100 KB, an animation at its limit goes over the free tier's 10 ms, which the decision below already allows.

**Decision: the free tier is enough for now.** Viewing fits in 10 ms, also with the new login, and so does publishing a normal HTML page. A 1 MB page, a page with 50 files, Markdown well over 10 KB, and, before the warm-up, many MCP requests after a quiet spell go over. Cloudflare didn't stop any test publish, even at 259 ms, but it doesn't promise that. A publish that is stopped is safe, because the live pointer moves last. Upgrade to the paid plan if `exceededCpu` errors show up in the Worker's logs.

**Decision: `edit` keeps its 1 MB limit.** A small edit to a 1 MB file costs about as much as publishing one, and all six test edits succeeded. A lower limit on `edit` alone would allow pages that can be published but not edited. If `exceededCpu` errors show up and we stay on the free tier, lower both limits.

## Format results (ticket 30)

Checked on 2026-12-27 on usepostcard.app, with one private artifact for each format.

| Check | HTML | Markdown | Slides | Sheet |
| --- | --- | --- | --- | --- |
| Edited, then rolled back, on the same link | Works | Works | Works | Works |
| Opened signed out | Refused (403) | Refused (403) | Refused (403) | Refused (403) |
| Opened signed in, in desktop Chromium | Works | Works | Works | Works |
| Phone-size window (390 × 844) in Chromium | Not checked | Works | Works | Works |

- **Markdown:** a link to a second page works, and long code scrolls inside its own box.
- **Slides:** the arrow keys work without clicking the slide first, and so do both buttons. On a phone-size window, the slides are one scrolling column.
- **Sheets:** amounts sort as numbers, and the CSV downloads. A sheet of 5,000 rows, the old limit, sorts and scrolls to the end with its header in view.
- **Downloads:** a Word file and a PDF linked from an HTML page downloaded on a computer, identical to the uploaded files.
- **Not checked yet:** a real iPhone or Android phone, including downloads there.

## To prove in milestone 1

- ~~The signed-path iframe works with a multi-file page in Safari, Chrome, and Firefox.~~ Proven (see "Prototype results").
- Browser storage inside the iframe behaves acceptably, especially in Safari. It works, but Safari wipes it when it quits (see "Prototype results").
- ~~One artifact can't read another's storage or files.~~ Proven in Chrome (see "Isolation results").
- Publishing 1 MB of text stays under 10 ms of CPU. It takes about 18 ms, which is accepted (see "CPU time").
