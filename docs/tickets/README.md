# Milestone 7 tickets: editing together

These are the long versions of tickets 42 to 53 in [ISSUES.md](../../ISSUES.md#milestone-7-editing-together). They are written so that a model that has never seen this repo can do one ticket at a time. Read this page first, then [DESIGN.md, "Editing together"](../../DESIGN.md#editing-together), then your ticket.

The design was tried in a throwaway prototype before these were written. The code in the tickets comes from it, and it passed `pnpm check` (552 app tests and 39 content tests). Use it as a starting point, not as something to paste blindly: the code on `main` may have moved since, and each ticket says what to check.

The whole prototype is a patch in [this gist](https://gist.github.com/ehcaw/f7934b50d6dda50d19a52c8009506eeb), made against commit 589ae46. Download it with `gh gist view f7934b50d6dda50d19a52c8009506eeb --raw > /tmp/prototype.patch`. It has the tests in full, which the tickets only describe. **Don't apply it whole**: it has the work of tickets 42 to 50 mixed together, and its `theme/live.js` reloads the page, which ticket 44 changes. Read the parts your ticket names (search for `diff --git a/<path>`). It has no editor page and no editor bundle (tickets 51 and 52); `GET /edit/<id>` in it returns JSON.

## Order

| # | Ticket | After | Size |
|---|---|---|---|
| 42 | [One room per artifact](42-room.md) | – | M |
| 43 | [Announce changes](43-announce.md) | 42 | S |
| 44 | [New version banner on open pages](44-banner.md) | 43 | M |
| 45 | [Editor role](45-editor-role.md) | – | M |
| 46 | [Roles in the Share popover](46-share-roles.md) | 45 | S |
| 47 | [Drafts in the room](47-draft.md) | 42, 45 | L |
| 48 | [Publish and discard a draft](48-publish-draft.md) | 43, 47 | M |
| 49 | [Preview files from the room](49-draft-files.md) | 47 | M |
| 50 | [Preview route on the content Worker](50-preview-route.md) | 49 | M |
| 51 | [Editor bundle](51-editor-bundle.md) | – | M |
| 52 | [The editor page](52-editor-page.md) | 46, 48, 50, 51 | L |
| 53 | [Prove the milestone](53-prove.md) | 44, 52 | M |

42 and 45 and 51 can be done at the same time, by different people. Land each ticket as its own pull request, in this order. **Ticket 49 must be deployed before ticket 50 is merged**: the content Worker's new service binding names an entrypoint of the app Worker, and Cloudflare refuses the content deploy if that entrypoint doesn't exist yet.

## The repo in two minutes

- pnpm monorepo, Node 26, pnpm 12, TypeScript 7 in strict mode. `pnpm install`, then `pnpm check` runs every type check and every test. **Run `pnpm check` before you say a ticket is done, and paste the last lines of its output in the pull request.**
- `apps/app`: the trusted App Worker at `usepostcard.app`. It has D1 (`env.DB`), R2 (`env.FILES`), the token private key, and after ticket 42 the room (`env.ROOM`).
- `apps/content`: the Content Worker at `*.pointer.ink`. It serves untrusted files that people and agents publish. **It must never get D1, the room, or any other binding than R2 and, after ticket 50, `DRAFTS`.** This split is the main security boundary of the whole project (DESIGN.md, "Viewing an artifact").
- `packages/shared`: code used by both, such as signed tokens (`token.ts`) and the CSP (`security.ts`).
- Tests run inside the Workers runtime with `@cloudflare/vitest-plugin`. Each test file gets fresh local D1, R2 and Durable Objects. Test helpers: `apps/app/test/users.ts` (`owner`, `newUser`, `grant`, `signedIn`), `apps/app/test/mcp-client.ts`, and after ticket 42 `apps/app/test/sockets.ts` and `apps/app/test/editor.ts`.
- After any change to a `wrangler.jsonc`, run `pnpm types` in that app and commit the changed `worker-configuration.d.ts`. Never edit that file by hand.
- D1 migrations are in `apps/app/migrations`, numbered. The next one is `0006`. The deploy workflow stops while a migration isn't applied to the real database, so say in the pull request that one must be applied (README.md, "Development").

## How code is written here

Read a few files near the ones you change before you write anything, and match them.

- Comments say why, not what, in short plain sentences. Every file starts with a comment that says what it is for and points to DESIGN.md.
- Expected outcomes are returned as typed results (`{ ok: false, error: "..." }`), not thrown. Only real failures (R2 or D1 down) throw.
- A private artifact and a missing one must look the same to someone without access: same status, same body. Keep this in every new route.
- Every web request that changes something needs our own `Origin`. `index.ts` checks it for POSTs only. **WebSocket requests are GETs, so every WebSocket route must check `isSameOrigin` itself.**
- No new dependencies unless the ticket names them, with their exact versions.
- Don't change files a ticket doesn't mention without saying why in the pull request.

## Words

- **Room**: one Durable Object per artifact, named by the artifact's ID (`Room` in `apps/app/src/room.ts`). Everyone who has the artifact open is connected to it.
- **Viewer** connection: a page at `/a/<id>`. It only ever gets the text `check`.
- **Editor** connection: a page at `/edit/<id>`. It syncs the draft with Yjs.
- **Draft**: the text being edited, in the room, based on one version (its *base*). Only editors see it. Publishing it makes a new version.
- **Agent wins**: if a version is published anywhere else while a draft exists (an agent's `edit`, a `rollback`), the draft is thrown away and the editors reload onto the new version. Their unpublished edits are lost. This was decided on purpose: it keeps the rules simple, and agents are how most versions are made.

## When you are stuck

Don't guess at Cloudflare or library behaviour. The tickets name the source files of PartyServer and y-partyserver to read (`apps/app/node_modules/partyserver/dist/index.js`, `apps/app/node_modules/y-partyserver/dist/server/index.js`). If something in a ticket turns out to be wrong, stop, write down what you found in the pull request, and ask.
