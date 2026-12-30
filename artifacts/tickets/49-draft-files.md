# 49. Preview files from the room

Depends on: 47

Editors see a live preview of the draft, rendered as viewers will see it once published. This ticket is the app's half: a signed link to the preview, and a way for the content Worker to ask the room for one file of it. Ticket 50 is the content Worker's half.

## Background

- **The preview must be served from the artifact's own content origin** (`<contentId>.pointer.ink`), never from `usepostcard.app`: artifacts run their own scripts, and on our origin they could act as the signed-in editor. DESIGN.md, "Viewing an artifact", explains the split.
- The content Worker has no D1 and no room, on purpose. It gets one narrow way in: a [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/) to a `WorkerEntrypoint` class in the app, `DraftFiles`, with one method, `read`. The prototype showed this works in tests too (ticket 50).
- Access is checked by the app when it signs the link, as for view tokens. The link names the content ID, the artifact (which room), and the draft. It works for an hour, and stops working when the draft is replaced, because the room checks the draft ID.
- A draft token has **four** keys, `{ c, a, d, exp }`, and a view token has three, `{ c, v, exp }`. Each verifier accepts only its exact set of keys, so one can never be used as the other.
- Pages rendered from a source (Markdown, the sheet format, slides, and animations after ticket 40) are rendered from the draft's text, with the same `renderFiles` and `linkTheme` as publishing uses. Anything the draft doesn't hold (pictures, the theme) is served from the base version in R2.

## Steps

1. `packages/shared/src/token.ts`. Copy the changes from the patch (`diff --git a/packages/shared/src/token.ts`):
   - `DraftTokenPayload = { c: string; a: string; d: string; exp: number }`, with a comment on each key.
   - `isDraftPayload`: an object whose sorted keys are exactly `a,c,d,exp`; `c` matches `CONTENT_ID_PATTERN`; `a` matches `ID_PATTERN` (artifact IDs, `ids.ts`) — the prototype used `VERSION_ID_PATTERN` here; the stricter one is better; `d` matches `VERSION_ID_PATTERN` (a UUID passes it); `exp` a positive safe integer.
   - `signDraftToken(privateKey, contentId, artifactId, draftId, { now?, ttl? })`.
   - `verifyDraftToken(publicKey, token, expectedContentId, now?)`. A view token fails as `malformed`, and a draft token fails `verifyToken` as `malformed`.
   - Move the shared parts of signing and verifying into `signPayload` and `verifyAny`, so the two kinds don't drift apart. `verifyToken` must behave exactly as before: its tests in `packages/shared/test` must pass unchanged.
   - Export the new names from the package's index if it has one.

   Tests in `packages/shared/test/token.test.ts`: a draft token verifies; a view token fails `verifyDraftToken` and a draft token fails `verifyToken`; wrong content, expired, bad signature, an extra key, a missing key.

2. `room.ts`:

   ```ts
   /** What the content Worker gets for one path of the preview (content's draft.ts). */
   export type DraftRead =
     | { kind: "text"; content: string; contentType: string }
     /** Not part of the draft (a picture, the theme): serve this version's file from R2. */
     | { kind: "base"; versionId: string }
     /** No such draft any more. */
     | { kind: "gone" };
   ```

   `readFile(contentId, draftId, path): DraftRead`, and the small `errorPage`, as in the patch. In short:
   - No draft, another draft ID, or another content ID: `gone`.
   - A file of the draft: its text.
   - A page rendered from a source of the draft (`isSource(draft.format, f.path)` and the source's path with `.html`): render it from the draft text with `renderFiles` and `linkTheme`. If it can't be rendered, an HTML page that lists the issues. Cache the result by text in `#rendered`, a `Map`, and clear the map in `onSave` and `#clear`.
   - Anything else: `base`, with the draft's base version.

   **Check how `render.ts` on `main` names a rendered page** before trusting `.replace(/\.[^./]+$/, ".html")`. Use the same function publishing uses, if there is one; if not, add one there and use it in both places.

3. `index.ts`, the entrypoint:

   ```ts
   import { WorkerEntrypoint } from "cloudflare:workers";
   import type { DraftRead } from "./room";
   import { findRoom } from "./socket";

   /**
    * What the content Worker may ask the app: one file of a draft's preview (wrangler.jsonc of apps/content).
    * Only this. The content Worker gets no D1 and no room, so a bug there can't reach anything else.
    */
   export class DraftFiles extends WorkerEntrypoint<Env> {
     async read(artifactId: string, contentId: string, draftId: string, path: string): Promise<DraftRead> {
       return (await findRoom(this.env, artifactId)).readFile(contentId, draftId, path);
     }
   }
   ```

   Check `artifactId` against `ID_PATTERN` first and return `{ kind: "gone" }` if it doesn't match: `getByName` with any string makes a room.

4. `edit.ts`, one more route:

   ```
   GET /edit/<id>/preview?draft=   { src }: a fresh link to the draft's entry page
   ```

   ```ts
   export async function previewSource(env: Env, contentId: string, artifactId: string, draftId: string): Promise<string> {
     const key = await importTokenPrivateKey(env.TOKEN_PRIVATE_KEY);
     const token = await signDraftToken(key, contentId, artifactId, draftId);
     return `https://${contentId}.${env.CONTENT_DOMAIN}/d/${token}/${ENTRY_PATH}`;
   }
   ```

   It checks `edit` access like the other routes. It doesn't need to check the draft ID: a link to a wrong draft shows "gone".

5. Tests, in `room.test.ts`, calling `readFile` through `findRoom`:
   - A Markdown artifact: after an editor changes the heading, `readFile(..., "index.html")` has the new heading (match `/<h1[^>]*>New heading/`, the h1 has an id).
   - A theme file gives `base`. A wrong draft ID or content ID gives `gone`.
   - Broken source text gives the error page, not a throw.
   - `GET /edit/<id>/preview` gives a `src` on `https://<contentId>.pointer.ink/d/`, whose token verifies with `verifyDraftToken`, for an editor only.

## Deploy

**This ticket must be deployed before ticket 50 is merged.** Ticket 50's content Worker binds to `DraftFiles`, and Cloudflare refuses that deploy if the app doesn't export it yet. Say this at the top of the pull request.

## Accept when

- [ ] `pnpm check` passes, with the tests above
- [ ] `verifyToken`'s existing tests are unchanged and pass
