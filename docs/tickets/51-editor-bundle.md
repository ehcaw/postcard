# 51. Editor bundle

Depends on: nothing

Build the browser code of the editor page into one JavaScript file that the app serves itself. Today every browser script is small, hand-written and inline. The editor needs CodeMirror, Yjs and the YProvider client, so it needs a build step.

## Background

- The prototype bundled these with esbuild: about **700 KB minified, 240 KB gzipped**. The app Worker is about 530 KB gzipped today, and the free plan allows 3 MB gzipped, so serving the bundle from the Worker is fine. No R2, no CDN, no other host: the editor page's CSP allows scripts from our own origin only.
- The bundle is built into `apps/app/src/editor/editor.js`, which is **not committed** (git-ignored). The Worker imports it as text, like `theme/*.js`, and serves it at `/_editor/editor.js?v=<hash>`. The hash in the URL lets it be cached for a year.
- Wrangler runs `build.command` before `wrangler dev` and `wrangler deploy`. The tests and the type check don't run it, so the `test` and `typecheck` scripts run the build first.

## Steps

1. Dev dependencies in `apps/app/package.json`, exact versions (the prototype used these; check for newer patch versions and use them if `pnpm check` passes):

   ```
   esbuild 0.28.2
   codemirror 6.x (the meta package), @codemirror/state, @codemirror/view, @codemirror/lang-html, @codemirror/lang-markdown, @codemirror/lang-css, @codemirror/lang-javascript
   y-codemirror.next 0.3.6
   ```

   `yjs`, `y-partyserver` (its `/provider` export is the client) and `y-protocols` are already dependencies after ticket 42. If this ticket is done first, add them here with the versions from ticket 42.

   They are dev dependencies because the Worker never runs them; it only serves the built file.

2. `apps/app/client/editor.ts`, new. For this ticket, only enough to prove the build: import `EditorView` and `basicSetup` from `codemirror`, `yCollab` from `y-codemirror.next`, `YProvider` from `y-partyserver/provider` and `* as Y` from `yjs`, and export nothing. Ticket 52 writes the real code. A one-line file comment says what it is.

   `apps/app/client/tsconfig.json`: extends `../../../tsconfig.base.json` (check the path), `"lib": ["ES2024", "DOM", "DOM.Iterable"]`, `"noEmit": true`, includes `*.ts`. The Worker's tsconfig must not include `client/`: it has no DOM types. Check `apps/app/tsconfig.json`'s `include`.

3. `apps/app/scripts/build-editor.mjs`, new:

   ```js
   // Builds the editor page's script (ticket 51; DESIGN.md, "Editing together") into src/editor/editor.js,
   // which the Worker imports as text. The output isn't committed.
   import { build } from "esbuild";

   await build({
     entryPoints: ["client/editor.ts"],
     outfile: "src/editor/editor.js",
     bundle: true,
     minify: true,
     format: "iife",
     target: "es2022",
     legalComments: "eof",
     logLevel: "warning",
   });
   ```

   `legalComments: "eof"` keeps the libraries' licence notices in the file. The libraries are MIT; that's enough.

4. Scripts in `apps/app/package.json`:

   ```json
   "build:editor": "node scripts/build-editor.mjs",
   "typecheck": "pnpm build:editor && tsc -p . && tsc -p client",
   "test": "pnpm build:editor && vitest run"
   ```

   and in `apps/app/wrangler.jsonc`: `"build": { "command": "pnpm build:editor" }`, with a comment.

5. `.gitignore`: `apps/app/src/editor/`.

6. Serve it. `apps/app/src/env.d.ts`: declare `./editor/editor.js` as a text module. `wrangler.jsonc` rules: add `"**/editor/*.js"` to the Text globs. Then `apps/app/src/editor-script.ts`, new:

   ```ts
   /** The editor page's script (client/editor.ts), served with a hash in its URL so it can be cached for good. */
   import editorJs from "./editor/editor.js";
   import { hashScript } from "./page";

   const hash = hashScript(editorJs).then((h) => h.replace(/[^A-Za-z0-9]/g, "").slice(0, 16));

   export const editorScriptUrl = async () => `/_editor/editor.js?v=${await hash}`;

   export async function serveEditorScript(url: URL): Promise<Response> {
     const fresh = url.searchParams.get("v") === (await hash);
     return new Response(editorJs, {
       headers: {
         "content-type": "text/javascript; charset=utf-8",
         // An old or missing hash still gets the script, but only for a minute.
         "cache-control": fresh ? "public, max-age=31536000, immutable" : "public, max-age=60",
         "x-content-type-options": "nosniff",
       },
     });
   }
   ```

   And the route in `index.ts`: `if (url.pathname === "/_editor/editor.js") return serveEditorScript(url);`. Check that `hashScript` returns base64 of SHA-256; if it's named or shaped differently on `main`, adapt.

7. `.github/workflows/deploy-app.yml`: add `apps/app/client/**` and `apps/app/scripts/**` to `paths`. Check the CI workflow (`.github/workflows/check.yml` or similar) runs `pnpm check`, which now builds the bundle; nothing else should be needed.

8. Tests, `apps/app/test/editor-script.test.ts`:
   - `GET /_editor/editor.js?v=<the hash>` is 200, JavaScript, cached for a year. Without the hash, a minute.
   - The URL from `editorScriptUrl()` is the one that's cached for a year.
   - The script is under 1 MB (a check that the build minified it).

## Gotchas

- `@codemirror/*` packages must all resolve to one copy of `@codemirror/state`, or CodeMirror throws "Unrecognized extension value" in the browser. After `pnpm install`, run `pnpm why @codemirror/state` in `apps/app` and check there's one version.
- y-codemirror.next and yjs: the same. Two copies of yjs break Yjs silently ("Yjs was already imported"). `pnpm why yjs`.
- Don't put `editor.js` under `theme/`: the Text rule for `theme/*.js` would still work, but the theme is published into every artifact.

## Accept when

- [ ] `pnpm check` passes on a fresh clone (delete `apps/app/src/editor/` first)
- [ ] `pnpm --filter @postcard/app exec wrangler deploy --dry-run --outdir /tmp/x` shows the gzipped size; write it in the pull request. It must be under 1.5 MB.
