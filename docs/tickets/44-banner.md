# 44. New version banner on open pages

Depends on: 43

When a new version is published, someone with the artifact open at `/a/<id>` sees a small banner: "There's a new version" with a "Show it" button. The page never swaps the artifact by itself, because the person may be in the middle of reading, scrolling or filling something in. When access is lost, the page reloads to show why.

## Background

- The page is built in `apps/app/src/wrapper.ts`. It has one inline script, allowed by its hash in the CSP (`hashScript`, `page()` in `page.ts`). Today that script is `toggle.js` (light and dark) and, for the creator, `share.js`. Browser scripts are in `apps/app/src/theme/*.js` and are imported as text (the `rules` in `wrangler.jsonc`, declared in `src/env.d.ts`).
- The artifact is in an iframe on `<contentId>.pointer.ink`, with a signed link that works for an hour (`signedSource`). The new version needs a new link, from `GET /live/<id>` (ticket 42).
- To change the iframe without adding a step to the back button, use `frame.contentWindow.location.replace(src)`. Setting `frame.src` adds one.
- **The room only ever says `check`.** What to show and whether the person may still see it always comes from `/live/<id>`, which checks access. Never trust a version or link from the socket.

## Steps

1. `wrapper.ts`:
   - Import `livePath` and `signedSource` from `./live` (ticket 42 moved `signedSource` there) and `liveJs from "./theme/live.js"`.
   - The script for everyone: `const script = toggleJs + liveJs + (sharing ? shareJs : "");`
   - `connect: true` in the `page()` options, for everyone: live.js needs `connect-src`.
   - On the iframe, before `${focus}`: ` data-live="${livePath(id)}" data-version="${artifact.liveVersionId}"`.
   - A banner, after the iframe, hidden until needed: `<div class="new-version" role="status" hidden>There's a new version <button type="button">Show it</button></div>`. `role="status"` makes screen readers say it without moving the focus.
   - Update the comment at the top of the file.

2. `apps/app/src/env.d.ts`: declare `./theme/live.js` like the other scripts. The Text rule `**/theme/*.js` already covers it.

3. `apps/app/src/theme/live.js`, new. Start from this; the prototype's version reloaded the iframe by itself, and this one shows the banner instead:

   ```js
   /*
    * Keeps the artifact on /a/<id> up to date (DESIGN.md, "Editing together"). It runs in our own page (wrapper.ts), not in artifacts.
    *
    * The room only says "check". What to show, and whether this person may still see it, always comes from /live/<id>.
    * A new version is never shown by itself: the banner asks first, so nobody loses their place.
    */
   (() => {
     const frame = document.querySelector("iframe[data-live]");
     const banner = document.querySelector(".new-version");
     if (!frame || !banner) return;
     const url = new URL(frame.dataset.live, location.href);
     let { version } = frame.dataset;
     let waiting; // The newest answer of /live/<id> that isn't shown yet.
     let checkTimer;
     let latestCheck = 0;
     let retryAfter = 1000;

     // Everyone hears of a change at the same moment, so each page waits a little, and a different time.
     function check(delay = Math.random() * 2000) {
       checkTimer ??= setTimeout(load, delay);
     }

     async function load() {
       checkTimer = undefined;
       const current = ++latestCheck;
       try {
         const res = await fetch(url, { cache: "no-store" });
         // Gone or not allowed any more. The page itself explains why.
         if (res.status === 404) return location.reload();
         if (!res.ok) throw new Error(`status ${res.status}`);
         const live = await res.json();
         // A newer check has started, and its answer counts.
         if (current !== latestCheck) return;
         if (live.version === version) {
           waiting = undefined;
           banner.hidden = true;
           return;
         }
         waiting = live;
         banner.hidden = false;
       } catch {
         check(10000 + Math.random() * 10000);
       }
     }

     banner.querySelector("button").addEventListener("click", () => {
       if (!waiting) return;
       version = waiting.version;
       // Unlike setting src, this adds no step to the back button.
       frame.contentWindow.location.replace(waiting.src);
       waiting = undefined;
       banner.hidden = true;
       frame.focus();
     });

     function connect() {
       const address = new URL(url);
       address.protocol = url.protocol.replace("http", "ws");
       address.searchParams.set("version", version);
       const socket = new WebSocket(address);
       let answered = true;
       // Notices a connection that broke silently, for example while the computer slept.
       const pings = setInterval(() => {
         if (!answered) return socket.close();
         answered = false;
         if (socket.readyState === WebSocket.OPEN) socket.send("ping");
       }, 60000);

       socket.addEventListener("message", ({ data }) => {
         answered = true;
         if (data === "check") check();
         // "pong": it lasted at least a minute, so the next problem is a new one.
         else retryAfter = 1000;
       });
       socket.addEventListener("close", ({ code }) => {
         clearInterval(pings);
         // CLOSE_CHECK in socket.ts: access may have changed.
         if (code === 4000) check(0);
         setTimeout(connect, retryAfter * (1 + Math.random()));
         retryAfter = Math.min(retryAfter * 2, 300000);
       });
     }
     connect();
   })();
   ```

   Things to keep:
   - The version sent on connect is the one **shown**, not the one waiting. A reconnect while the banner is up gets `check` again (`behind`), which is harmless.
   - The link in `waiting.src` expires after an hour. If the banner has been up longer than 50 minutes, fetch `/live/<id>` again on click instead of using it. Add that.
   - `retryAfter` doubles up to 5 minutes, with jitter. Don't remove the jitter: every open page reconnects at once after a deploy.

4. CSS for the banner in the wrapper page's styles (find where `header` and `.share` are styled, in `page.ts` or `theme.css`). Fixed at the bottom centre, above the iframe, using the existing colour variables so it works in light and dark mode. Keep it small. Look at the Share popover for the button style.

5. Tests, `apps/app/test/wrapper.test.ts` (or wherever the `/a/` page is tested):
   - The page has the `data-live` and `data-version` attributes, the hidden banner, and live.js in its one script, for a signed-out visitor of a public artifact and for the creator.
   - The CSP has `connect-src 'self' wss://usepostcard.app` for both.
   - The script hash in the CSP matches the script (there's a test for this already; make sure it still covers the page without the Share popover).

   The browser behaviour itself can't be tested with vitest here. Ticket 53 tests it in two real browsers.

## Gotchas

- Use `??=` and `?.` freely; the page supports the browsers that the rest of theme/*.js does.
- Don't use `innerHTML` in live.js. Nothing in it needs it.
- Ticket 40 (animations, milestone 6) may also change `wrapper.ts`. If it landed first, merge with care: the attributes go on the same iframe.

## Accept when

- [ ] `pnpm check` passes
- [ ] By hand with `pnpm dev`: open `/a/<id>` in a tab, publish a new version with MCP `edit`, and within a few seconds the banner shows. The old version stays until "Show it" is clicked. The back button doesn't go to the old version.
- [ ] By hand: make the artifact private while a signed-out tab has it open. The tab reloads and shows the not-found page.
