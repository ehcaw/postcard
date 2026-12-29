# 52. The editor page

Depends on: 46, 48, 50, 51

`/edit/<id>`: the page where editors change an artifact's text together, see a live preview, and publish. This is the only ticket with real browser code, and the one the prototype didn't build. Go slowly, and test by hand in two browsers as you go.

## What it looks like

```
┌──────────────────────────────────────────────────────────────────────────┐
│ [logo]  Title of the artifact · Editing      2 changes  [Discard] [Publish] │
├───────────────────────────────────┬──────────────────────────────────────┤
│ [index.md] [notes.md] [style.css] │                                      │
│                                   │                                      │
│  CodeMirror, the chosen file      │   preview iframe (the draft,         │
│                                   │   on <contentId>.pointer.ink/d/...)  │
│                                   │                                      │
└───────────────────────────────────┴──────────────────────────────────────┘
```

- File tabs only if there is more than one file. A tab with unpublished changes has a dot, and "changed" for screen readers.
- Under 900px wide: editor on top, preview below.
- Status, in the header, with `role="status"`: "No changes", "2 changes", "Publishing…", "Published", "Too large to publish", or an error message. "Connecting…" while the socket is down.
- Other editors' cursors show in CodeMirror with their name (y-codemirror.next does this from awareness).

## Background

- **Server side** is in `edit.ts` (tickets 47 to 49). This ticket changes only `GET /edit/<id>`, from JSON to the page, and adds an "Edit" link to `/a/<id>`.
- **Client side** is `apps/app/client/editor.ts`, built by ticket 51 into a script served at `/_editor/editor.js?v=…`.
- The page has **no inline script**. It passes what the script needs in `data-` attributes, and its CSP allows only that one script URL. A CSP path source like `https://usepostcard.app/_editor/editor.js` matches that path exactly (any query string).
- **YProvider** is the Yjs client of y-partyserver (`y-partyserver/provider`). Read its source in `node_modules/y-partyserver/dist/provider/` before writing the client. What the prototype found:
  - `new YProvider(location.host, id, doc, { prefix: "/edit/<id>/socket", params: { draft }, connect: true, disableBc: true })`. With `prefix`, it connects to `wss://<host><prefix>` and ignores the room name.
  - **`disableBc: true` is required.** Without it, YProvider syncs between tabs with a BroadcastChannel, and a stale tab with an old draft would push its old text into a new tab's document.
  - It reconnects by itself after any close. For our close codes it must not: on 4000 or 4001, call `provider.disconnect()` (or set `shouldConnect = false`; read the source) and then act as below.
  - Custom messages from the room (`sendCustomMessage`) arrive as an event on the provider. Find its name in the source (`custom-message` in the prototype's version). Each is a JSON string: `{ type: "state", changed, tooLarge }` or `{ type: "published" }`.
- Close codes: `4000` (`CLOSE_CHECK`): reload the page; the server decides what it shows (the editor again, a new draft, or not found). `4001` (`CLOSE_REPLACED`): someone published elsewhere and the draft was replaced. Go to `/edit/<id>?replaced=1`, which shows the new draft with a notice: "A new version was published while you were editing, so your unpublished changes were replaced."
- The preview link expires after an hour. Fetch a new one from `/edit/<id>/preview?draft=` when the current one is older than 50 minutes.

## Steps

1. `edit.ts`, `GET /edit/<id>`. After the checks, `openDraft()`:
   - ok: the page below.
   - `too-large`: a message page (`message()` in `page.ts`): "This artifact is too big to edit in the browser. Ask your agent to change it." 409.
   - `nothing-to-edit`: "This artifact has no text to edit in the browser." 409.
   - `no-artifact`: the same 404 page as for no access.

   The page, with `page()` from `page.ts`. It needs a CSP with `script-src <APP_ORIGIN>/_editor/editor.js` and `connect-src 'self' wss://usepostcard.app`. `page()` and `wrapperCsp` only know script hashes today: add an option `scriptUrl` to both, used instead of `scriptHash`, with a comment. Update the comment above `wrapperCsp`.

   The body:

   ```html
   <header>{LOGO}<h1>{title}</h1><span class="mode">Editing</span>
     <span class="status" role="status">Connecting…</span>
     <form method="post" action="/edit/{id}/discard"><input type="hidden" name="draft" value="{draftId}"><button class="discard">Discard</button></form>
     <form method="post" action="/edit/{id}/publish"><input type="hidden" name="draft" value="{draftId}"><button class="publish s-btn" disabled>Publish</button></form>
   </header>
   {replaced notice, if ?replaced=1}
   <main id="editor" data-id="{id}" data-draft="{draftId}" data-files="{JSON of file paths, escaped}" data-preview="{src}">
     <nav class="files" aria-label="Files"></nav>
     <div class="code"></div>
     <iframe title="Preview of {title}" src="{src}" sandbox="{IFRAME_SANDBOX}" referrerpolicy="no-referrer"></iframe>
   </main>
   <script src="{editorScriptUrl()}" defer></script>
   ```

   Escape everything with `escapeHtml`. `src` is `previewSource(...)` from ticket 49. Use the wrapper page's header styles; add the rest of the CSS in `page.ts`'s style or a new `edit.css` imported as text, whichever the code on `main` does for pages.

   The forms work without the script (they POST, and the JSON answer is shown). With the script, it sends them with `fetch` and shows the answer in the status.

2. `apps/app/client/editor.ts`. Its parts, in order:

   ```ts
   /**
    * The editor page, /edit/<id> (DESIGN.md, "Editing together"). Built into src/editor/editor.js (ticket 51).
    * One Yjs document, synced with the artifact's room. One Y.Text per file, named "file:<path>".
    */
   import { basicSetup, EditorView } from "codemirror";
   import { yCollab } from "y-codemirror.next";
   import YProvider from "y-partyserver/provider";
   import * as Y from "yjs";
   ```

   - Read `data-id`, `data-draft`, `data-files`, `data-preview` from `#editor`.
   - `const doc = new Y.Doc()`; the provider as above.
   - Awareness: `provider.awareness.setLocalStateField("user", { name, color })`. The name is the editor's email address, passed in a `data-name` attribute (only other editors see it, and the creator invited each of them). The colour: pick one of six from a hash of the name.
   - One `EditorView` per file, made when its tab is first opened, kept after. Extensions: `basicSetup`, the language by extension (`.md` markdown, `.html` html, `.css` css, `.js` javascript, anything else none), `EditorView.lineWrapping`, `yCollab(doc.getText("file:" + path), provider.awareness)`, and a theme that uses the page's colour variables so it works in light and dark mode.
   - Tabs: `<button role="tab" aria-selected>` in `nav.files`, arrow keys move between them (look at how the Share popover handles keys). The selected file is remembered in `location.hash`.
   - On `state`: update the status ("No changes" / "N changes" / "Too large to publish"), the dots on the tabs, and `publish.disabled = changed.length === 0 || tooLarge`. Then reload the preview.
   - On `published`: status "Published", reload the preview.
   - Reload the preview: at most once a second (trailing). `frame.contentWindow.location.replace(src)`, with a fresh `src` if the current one is older than 50 minutes. The iframe loses its scroll position; that is accepted for now.
   - Close codes 4000 and 4001: as above. Other closes: status "Connecting…", and let YProvider reconnect.
   - Publish: `fetch(form.action, { method: "POST", body: new FormData(form) })`. 200: "Published". 409: the `message` from the answer. Anything else or a network error: "Couldn't publish. Try again." Disable the button while it runs.
   - Discard: `confirm("Throw away the changes nobody has published?")`, then POST, then the room closes the socket with 4000 and the page reloads by itself.

   Keep it in one file unless it passes about 300 lines; then split it in `client/` by part.

3. `wrapper.ts`: an "Edit" link in the header of `/a/<id>`, to `/edit/<id>`, for anyone who `can(user, "edit", artifact)`: the creator and editors. Not for anyone else. Put it before the Share button.

4. Tests, `apps/app/test/edit-page.test.ts`:
   - An editor gets 200 HTML with the data attributes, the script tag with the hashed URL, and a CSP with exactly that `script-src`, the `wss:` `connect-src`, and `frame-src https://*.pointer.ink`. No inline script.
   - The creator too. A viewer-role account, an account with no grant and a signed-out visitor get the same 404.
   - `?replaced=1` shows the notice. A title with `<script>` in it is escaped.
   - The too-large and nothing-to-edit pages.
   - `/a/<id>` has the Edit link for the creator and an editor, not for a viewer or a signed-out visitor.

## Test by hand

With `pnpm dev:app` and `pnpm dev:content`, and two browsers (or one normal window and one private window) signed in as the creator and an editor:

- [ ] Both open `/edit/<id>`. Typing in one shows in the other within a second, with the other's cursor and name.
- [ ] The preview updates about a second after typing stops, in both.
- [ ] A third window, signed out, on `/a/<id>` of an unlisted artifact, sees none of it until Publish, then the "New version" banner (ticket 44).
- [ ] Publish: both editors see "Published". The changes count goes to 0.
- [ ] An agent publishes with MCP `edit` while both editors have unpublished text: both reload with the notice, and the agent's text is in the editor.
- [ ] The creator changes the editor to viewer in the Share popover: the editor's page reloads to the not-found page.
- [ ] Two tabs of the same editor work, and closing one doesn't affect the other.
- [ ] Turn the network off for 30 seconds and type; turn it on. The edits sync.
- [ ] Everything works with the keyboard only, and in dark mode.

Write what you tried, and anything that didn't work, in the pull request.

## Accept when

- [ ] `pnpm check` passes, with the tests above
- [ ] Every box in "Test by hand" is ticked, or the pull request says why not
