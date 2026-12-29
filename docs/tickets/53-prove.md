# 53. Prove the milestone

Depends on: 44, 52

Deploy everything, try it in two real browsers on the real domains, and write down what was found. Fix small problems here. Write big ones up as new tickets.

## Steps

1. **Deploy, in order.** Each step's GitHub Actions deploy must finish before the next merge.
   1. Apply migration 0006 to the real database (README.md, "Development"; `wrangler d1 migrations apply DB --remote`). The app deploy stops while it is pending.
   2. The app, with the room and `DraftFiles` (tickets 42, 43, 45 to 49). The first deploy with a Durable Object also creates the namespace: check the deploy log says so.
   3. The content Worker with the `DRAFTS` binding (ticket 50).
   4. The app with the bundle and the page (tickets 44, 46, 51, 52), if not already.

   If anything has to be rolled back: the app can't drop the `Room` class while the content Worker binds to `DraftFiles`, and never delete a deployed DO migration tag. Roll back the content Worker first.

2. **Two browsers**, on `usepostcard.app`, with a real artifact of each format (HTML, Markdown, the sheet format, slides, and animations if milestone 6 is done). Do every box of "Test by hand" in ticket 52 again, plus:
   - [ ] A phone on mobile data has `/a/<id>` open. Publish from the desktop. The banner shows on the phone.
   - [ ] Leave an editor tab open overnight (or with the computer asleep for an hour). In the morning it reconnects, or reloads, and nothing typed before is lost.
   - [ ] Open DevTools on the viewer page: in the Network tab, the WebSocket's messages are only `check`, `ping` and `pong`.
   - [ ] Open DevTools on the editor page: no CSP errors in the console.
   - [ ] An artifact near 1 MiB of text opens and types without lag. One just over gets the "too big" page.

3. **Costs.** In the Cloudflare dashboard, after a day of use: Durable Object requests and duration, and the app Worker's size (`wrangler deploy` prints it). Write the numbers in DESIGN.md. The free plan allows 100,000 DO requests a day; work out roughly how many open pages and edits that is.

4. **Docs.**
   - DESIGN.md, "Editing together": replace "Planned" with what was built, and add what this ticket found.
   - README.md: one line on editing in the browser, where the README lists what Postcard does.
   - The MCP `guide` text (search `mcp.ts` for the guide or instructions), if it says anything about who can change an artifact.
   - ISSUES.md: tick tickets 42 to 53.
   - Delete `docs/tickets/prototype.patch`.

## Accept when

- [ ] Everything in step 2 is ticked, or written up as a new ticket
- [ ] DESIGN.md has the results and the costs
