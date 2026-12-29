# 50. Preview route on the content Worker

Depends on: 49, **deployed**

The content Worker serves a draft's preview at `/d/<draft token>/<path>`, asking the app for each file through the `DRAFTS` service binding.

## Background

- `apps/content/src/serve.ts` serves `/t/<view token>/<path>` from R2. `/d/` works the same way, except where each file comes from.
- The content Worker must not import anything from `apps/app`. So it types the binding by hand.
- Everything under `/d/` is `cache-control: no-store`: the text changes with every keystroke, and a cached old preview would be confusing.
- A deleted artifact (`isDeleted` in `serve.ts`) gets 410, as on `/t/`.

## Steps

1. `apps/content/wrangler.jsonc`, before `r2_buckets`:

   ```jsonc
   // The draft previews of /d/ (DESIGN.md, "Editing together"). Only the app's DraftFiles entrypoint, which
   // reads one file of a draft and nothing else. Not the room, and not D1.
   "services": [{ "binding": "DRAFTS", "service": "shard-app", "entrypoint": "DraftFiles" }],
   ```

   Check that `shard-app` is the app Worker's `name` in `apps/app/wrangler.jsonc`. Run `pnpm types` in `apps/content`.

2. `serve.ts`: split the part of `serveFile` after the token check into an exported `serveVersionFile(request, env, contentId, versionId, path, cacheControl)`. `serveFile` calls it with the same `cache-control` as today. Export `isDeleted`. The existing tests must pass unchanged.

3. `apps/content/src/draft.ts`, new. Copy `serveDraftFile` from the patch. It:
   - matches `/^\/d\/([^/]+)\/(.*)$/`, gets the content ID from the host;
   - verifies the token with `verifyDraftToken` (403 with the reason, as `/t/` does);
   - checks the path with `filePathFromUrl`, and `isDeleted` (410);
   - calls `env.DRAFTS.read(artifactId, contentId, draftId, path)`:
     - `base`: `serveVersionFile(..., read.versionId, path, "no-store")`;
     - `gone`: 410, "this draft was replaced. Reload the editor";
     - `text`: the text, with its content type and `no-store`. HEAD gets no body.

   The hand-typed binding:

   ```ts
   /** What DraftFiles.read returns. Kept in step with DraftRead in apps/app/src/room.ts. */
   export type DraftRead =
     | { kind: "text"; content: string; contentType: string }
     | { kind: "base"; versionId: string }
     | { kind: "gone" };

   /**
    * The app's DraftFiles entrypoint. Typed here by hand: generating it from the app's config would
    * bring the app's code into this Worker's build.
    */
   type DraftFiles = { read(artifactId: string, contentId: string, draftId: string, path: string): Promise<DraftRead> };
   ```

   and `(env.DRAFTS as unknown as DraftFiles).read(...)`.

   If the app throws (room down), answer 503 and log it. Don't let the error's text reach the response.

4. `index.ts`: `if (url.pathname.startsWith("/d/")) return serveDraftFile(request, url, env);` after the `/t/` route. Responses still go through `withSecurityHeaders`, so the artifact's CSP applies to the preview too.

5. `apps/content/vitest.config.ts`: a fake app Worker, so the binding works in tests:

   ```ts
   miniflare: {
     bindings: { TOKEN_PUBLIC_KEY: testKey },
     // Stands in for the app Worker's DraftFiles (wrangler.jsonc, "services"). See test/draft.test.ts.
     workers: [
       {
         name: "shard-app",
         modules: true,
         compatibilityDate: "2026-12-01",
         script: `
           import { WorkerEntrypoint } from "cloudflare:workers";
           export default { fetch: () => new Response("not used", { status: 404 }) };
           export class DraftFiles extends WorkerEntrypoint {
             read(artifactId, contentId, draftId, path) {
               if (draftId !== "draft1") return { kind: "gone" };
               if (path === "index.html") return { kind: "text", content: "<p>draft of " + artifactId + "</p>", contentType: "text/html; charset=utf-8" };
               return { kind: "base", versionId: "v1v1v1v1v1v1v1v1v1v1" };
             }
           }`,
       },
     ],
   },
   ```

   Use the compatibility date from `wrangler.jsonc`. Make the fake's artifact ID and content ID match ticket 49's patterns.

6. Tests, `apps/content/test/draft.test.ts`:
   - A draft token for `draft1` serves the text, with `no-store` and the content CSP headers.
   - Another path is served from R2 (put a file at `v1v1v1v1v1v1v1v1v1v1` in the test bucket first), with `no-store`.
   - Another draft gets 410. A view token on `/d/` gets 403 malformed, and a draft token on `/t/` too. A token for another content ID gets 403. A deleted artifact gets 410.

## Deploy

Merge only after ticket 49 is live: `curl` the app and check the deploy log in GitHub Actions. If the content deploy fails with an error about the entrypoint, the app isn't deployed yet; run the deploy again once it is.

## Accept when

- [ ] `pnpm check` passes, with the tests above
- [ ] `apps/content/wrangler.jsonc` has no binding but `FILES` and `DRAFTS`
- [ ] Nothing in `apps/content` imports from `apps/app`
