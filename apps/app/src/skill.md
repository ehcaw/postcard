---
name: postcard
description: Create beautiful, self-contained artifacts and publish them to Postcard over MCP — web pages, Markdown documents, slideshows, sortable spreadsheets, and animated explainers — then edit, share, roll back, or delete them. Use when the user asks for a shareable page, invitation, report, guide, deck, table, or animation, mentions Postcard, or wants to change an existing Postcard artifact.
metadata:
  author: Postcard
  version: "1.0"
---

# Postcard

Postcard turns what you make into a link. You publish over the MCP server at `https://usepostcard.app/mcp`; every artifact opens at `https://usepostcard.app/a/<id>`. Docs live at `https://docs.usepostcard.app`.

Your job is to make something the user is proud to send on the first try. Bring the design decisions with you: pick the right format, write real copy, and use Postcard's default theme instead of generic AI styling.

## The design bar

Every Postcard artifact should feel like a well-set editorial page: **ink on warm paper, flat, quiet, and confident**.

- **One clear idea.** Lead with the point. Cut filler paragraphs, repeated headings, and corporate throat-clearing. Prefer concrete numbers and plain words.
- **Type does the work.** Aileron for text and Paper Mono for code are already loaded. Use size, spacing, and hairline rules for hierarchy. Headings are regular weight, never bold. Never load another font.
- **Warm paper palette.** Light and dark modes are automatic. Use the `--s-*` variables or `light-dark(light, dark)`; never hardcode a color that only works in one mode.
- **Orange is an accent.** Use `--s-accent` for links, small labels, and short emphasis only. Never large fills, buttons, or backgrounds. Green and red are for small status labels.
- **Flat by default.** 4px corners, hairline borders, no gradients, no glows, no serifs, no emoji as icons. Use `.s-lift` on at most one hero card or image per screen.
- **Generous space.** Let sections breathe. One strong hero, then scannable sections. Avoid cramming everything above the fold.
- **Real components.** Use theme classes and semantic HTML rather than hand-styling every tag. Custom CSS should add layout or one distinctive detail, not fight the theme.
- **Sharp on every screen.** Mobile first, fluid widths, no fixed pixel widths on containers, no horizontal overflow. Tables scroll or collapse; grids wrap.
- **Icons and charts are inline SVG.** Draw them with `currentColor` or `var(--s-*)` so they follow light and dark mode. Never use an icon font or external chart library.
- **No dead links or placeholders.** No lorem ipsum, broken images, or fake buttons. Link external sites with `target="_blank" rel="noopener"`.

Theme classes:

| Use | Classes |
| --- | --- |
| Layout | `s-wide` (`<body class="s-wide">`, 1300px), `s-section`, `s-grid` (set `--s-col` for min column width), `s-row`, `s-nav`, `s-center` |
| Text | `s-display`, `s-lead`, `s-muted` |
| Buttons | `s-btn` (one main action), plain `<button>` (secondary), `s-btn-ghost`, add `s-lg` for large |
| Components | `s-card`, `s-lift`, `s-stat`, `s-tag`, `s-tag-green`, `s-tag-red`, `s-tag-accent`, `s-badge` |

CSS variables: `--s-canvas`, `--s-surface`, `--s-raised`, `--s-ink`, `--s-ink-soft`, `--s-ink-muted`, `--s-hairline-soft`, `--s-hairline`, `--s-hairline-strong`, `--s-accent`, `--s-green`, `--s-red`, `--s-font`, `--s-font-mono`, `--s-radius`, `--s-section`, `--s-shadow`.

The theme styles plain elements automatically: headings, paragraphs, lists, tables, code, blockquotes, `<details>`, forms, `<mark>`, images, and horizontal rules. Use those before adding CSS.

## Choose the right format

The format is fixed at creation, so choose first.

| Format | Source files | Use for | Do not use for |
| --- | --- | --- | --- |
| `html` (default) | `index.html` + optional `css/`, `js/`, images | Invitations, landing pages, visual reports, dashboards, calculators, custom layouts and interactivity | Plain text that Markdown already handles well |
| `markdown` | `index.md` + optional `.md` pages and assets | Notes, reports, guides, documentation, anything mostly text | Custom layouts or apps |
| `slides` | One `index.md`, split by `---` | Presentations that work as a deck on desktop and a column on phones | Long documents |
| `sheet` | One `index.csv` | Sortable lists, inventories, schedules, budgets | Rich layouts, formulas, or multiple tables |
| `animation` | One `index.md`, split into scenes by `---` | Short timed explainers, animated charts, motion stories | Static reading or step-by-step reference |

Most artifacts should use `theme: "default"`. Pass `theme: "none"` only for an `html` artifact where the user wants a completely different visual world and you are supplying the entire design. Markdown, slides, sheets, and animations always use the default theme.

## One-shot workflow

1. **Check access if unsure.** Call `whoami`. If `can_create` is false, stop and tell the user an invite is needed; do not attempt `create`.
2. **Read the brief.** Decide the single takeaway, then pick the smallest format that carries it. A short note is Markdown, a deck is slides, a table is a sheet, motion is animation, everything visual or interactive is HTML.
3. **Draft the complete artifact in memory.** Write real titles and copy. Include all files in one `create` call. For binary assets, upload first (see below).
4. **Self-review before publishing.** Check mobile layout, light/dark colors, relative paths, no external resources, no secrets, and that the copy has no placeholders. Run the final checklist below.
5. **Publish with `create`.** Give a crisp `title`, the `format`, the `files`, and a short version `note` when useful. Use the default theme unless there is a reason not to.
6. **Fix warnings.** `create` and `edit` return `warnings`. If there are any, fix them with `edit` until the list is empty.
7. **Report back.** Give the link, say who can open it (new artifacts are **private**), and offer to share it. Never open access wider unless the user asked.

## MCP tools

| Task | Tool | Key inputs |
| --- | --- | --- |
| Publish | `create` | `title`, `format?`, `theme?`, `files`, `note?` |
| Change a live artifact | `edit` | `id`, `base_version`, `edits?`, `files?`, `delete_paths?`, `note?` |
| Upload a binary | `request_upload` | `files: [{ filename, size }]`, then PUT to each `upload_url` |
| Read source | `read` | `id`, `path?`, `version?` |
| List your artifacts | `list` | `cursor?` |
| See versions | `list_versions` | `id`, `cursor?` |
| Undo an edit | `rollback` | `id`, `version`, `base_version` |
| Share with a person | `share` / `revoke` | `id`, `email` |
| Change visibility | `set_visibility` | `id`, `private` \| `unlisted` \| `public` |
| Delete | `delete` | `id` |
| Check account | `whoami` | none |
| Read this guide | `get_skill` | none |

Key rules:

- **`edit` always needs the live `base_version`.** Call `read` first; never guess it. Use `edits` with `path`, `old_text`, `new_text` for small changes. `old_text` must match exactly once.
- **Edit sources, not rendered output.** Change `.md` or `.csv`; Postcard re-renders the HTML. `edit` refuses rendered `.html` files.
- **All changes are atomic.** A failed edit publishes nothing. A stale `base_version` is refused with the live version in the error.
- **New artifacts are private.** `share` adds one email (no email is sent). `set_visibility` to `unlisted` or `public` returns a `confirm_url`; the user must open it in a browser while signed in. An agent cannot confirm it.
- **Anyone who can open an artifact can read its source.** Never put secrets, private speaker notes, or sensitive metadata in the files.
- **Delete only on request.** `delete` is permanent from the agent's side; confirm which artifact when unsure.
- **Limits:** 50 files per create, 100 per version, 1 MB of text per call, 100 KB of Markdown per call, 5 MB per file, 25 MB per version, 2,000 rows / 40,000 cells per sheet, 50 versions per UTC day, titles and notes up to 200 characters.

## Publish files and assets

- **Everything is bundled.** Artifacts have no internet access: no CDNs, web fonts, external scripts, remote images, or `fetch` to other hosts. Inline or upload everything.
- **Use relative paths.** Write `css/site.css`, `images/photo.jpg`, never `/css/site.css`; leading slashes lose the access token.
- **External links** must open in a new tab: `<a href="https://example.com" target="_blank" rel="noopener">`. Markdown links do this automatically.
- **Storage in the browser:** use `localStorage`, not cookies (cookies are shared across artifact subdomains).
- **Small pictures:** use inline SVG or a small `data:` URI. **Large images, video, audio, fonts, PDFs, Office files:** upload them.
- **Uploads:** call `request_upload` with exact `filename` and `size` in bytes, PUT the bytes to each `upload_url` (for example `curl --fail-with-body -T photo.jpg "<upload_url>"`), then pass the returned `upload_id` as the file's `upload_id` with a path that keeps the right extension. Files are published byte-for-byte. Strip photo metadata first, resize large photos, and convert HEIC to JPEG. Upload links are single-use and expire after 15 minutes; `upload_id` lasts 24 hours. Up to 20 files per call and 5 MB per file.
- **Reserved path:** `_theme/` belongs to Postcard and cannot be edited.

## HTML playbook

Write a complete document with `lang`, `viewport`, and a `<title>`. Postcard injects the theme stylesheet and script before your own styles, so your CSS wins.

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Summer supper</title>
  <style>
    .invite { min-height: 78vh; display: grid; align-content: center; justify-items: center; }
    .invite h1 { margin: 12px 0 8px; }
    .details { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; }
  </style>
</head>
<body>
  <main>
    <section class="invite s-center">
      <p class="s-tag-accent">You're invited</p>
      <h1 class="s-display">Summer supper</h1>
      <p class="s-lead">Saturday, 7 pm, in the garden.</p>
      <p class="s-row">
        <a class="s-btn s-lg" href="#details">See the details</a>
        <a class="s-btn-ghost" href="#menu">Menu</a>
      </p>
    </section>

    <section id="details" class="s-section">
      <div class="details">
        <div class="s-card">
          <p class="s-tag">When</p>
          <h3>Saturday, 7 pm</h3>
          <p class="s-muted">Come as you are. We'll eat outside if it's warm.</p>
        </div>
        <div class="s-card">
          <p class="s-tag">Where</p>
          <h3>12 Orchard Lane</h3>
          <p class="s-muted">Park on the street. The gate is on the left.</p>
        </div>
      </div>
    </section>
  </main>
</body>
</html>
```

For bigger pages use `<body class="s-wide">` and these patterns:

- **Invitation or event:** centered hero with `s-display` and `s-lead`; two actions max; details in a `s-grid` of `s-card` items; one `s-lift` at most.
- **Report or dashboard:** compact `s-nav`; hero headline plus 2–4 `.s-stat` cards; one authored chart; short findings sections; footnote or source line in `s-muted`.
- **Landing page:** wide body, short nav, left-aligned or centered hero, one row of three feature cards, one proof section, one closing call to action.
- **Interactive tool:** restrained form fields, a clear primary `.s-btn`, results live in a card, state saved in `localStorage`. Keep JavaScript inline or in a relative `.js` file.
- **Charts:** hand-write an inline `<svg viewBox="0 0 640 240" role="img" aria-label="...">`. Use `var(--s-ink)` for primary marks, `var(--s-hairline)` for tracks/grid lines, `var(--s-accent)` for one highlighted value, and text at 12–14px. Label values directly or keep a compact legend. No chart library.
- **Icons:** 16–20px inline SVG, 1.5–1.75px stroke, `currentColor`.
- **FAQ:** native `<details><summary>Question</summary><p>Answer</p></details>`.
- **Two-column content:** `display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 32px;` so it stacks on phones.

## Markdown playbook

Use `index.md` for the main page. Extra `.md` files become pages; link to them as `[Other](other.md)`. Do not include front matter. GitHub tables, task lists, heading links, and raw HTML work.

```markdown
# Looking after Biscuit

Biscuit is easy once you know the routine. He eats twice a day and will
pretend he hasn't.

## The routine

- **7 am** — half a pouch, in the green bowl
- **5 pm** — half a pouch, plus a little water
- **Fresh water** every morning

> He will say he hasn't eaten. He has.

## Contacts

| Who | When |
| --- | --- |
| Vet | Weekdays, 9–5 |
| Maya | Any time |
```

Write for scanning: one `#` title, short `##` sections, short paragraphs, bullets for lists, tables for comparisons, `>` for the one thing to remember. Open external links normally; Postcard adds `target="_blank"`. Use raw HTML sparingly for a lead paragraph, callout, or `<details>`.

## Slides playbook

One `index.md`. A line with only `---` starts a new slide; `***` draws a rule within a slide. Start with a `#` title slide and use `##` on the rest. On desktop slides show one at a time with arrow keys; on phones they become a readable column. Print gives one slide per page.

```markdown
# We should open on Mondays

A four-week test · Operations team

---

## Why Mondays

- Weekends are busy
- Mondays are quiet
- One test month would tell us

---

## The plan

| Week | Change |
| --- | --- |
| 1 | Open at 10 am |
| 2 | Track foot traffic |
| 3 | Ask regulars |
| 4 | Decide together |
```

Keep each slide to a heading and about six lines, or a heading and one image. Use short sentences and big ideas. Put images in the artifact (upload if binary) and reference them relatively. Everyone can read `index.md`, so no private speaker notes.

## Sheet playbook

One `index.csv`. The first row is the header; every row needs the same number of cells. Quote cells containing commas, quotes, or line breaks, and double inner quotes.

```csv
Plant,Water,Last repotted,Price
Monstera,Weekly,2026-01-07,$38
Olive tree,Weekly,2025-11-14,$32
Snake plant,Monthly,2026-01-02,$24
Pothos,Weekly,2025-12-20,$14
```

Make it sortable and readable: clear column names, one fact per column, dates as `YYYY-MM-DD`, numbers as plain values with consistent currency or units (`$38`, `12%`, `1,200`). Numeric columns align and sort as numbers; everything else sorts as text. No formulas, links, HTML, or extra tables. Keep it under 2,000 rows.

## Animation playbook

One `index.md`; each line with only `---` starts a new scene. Put the scene length in seconds on its first line as an HTML comment (`<!-- 6s -->`; default 5s). Limits: 60s per scene, 50 scenes, 5 minutes total.

The player shows one 16:9 scene at a time with play, pause, and scrubbing. Each scene is laid out on a fixed **960×540px** frame and scaled to fit the screen, so size in pixels and keep text at **28px or more** and headings at **48px or more**. On a phone the frame shrinks about 2.5×.

```markdown
<!-- 4s -->
<style>
  .opening { display: grid; place-content: center; height: 100%; text-align: center; }
  .opening h1 { margin: 0; font-size: 64px; line-height: 1.05; letter-spacing: -.03em; animation: opening-in .8s cubic-bezier(.2,.7,.2,1) both; }
  .opening p { margin: 20px 0 0; font-size: 28px; color: var(--s-ink-soft); }
  @keyframes opening-in { from { opacity: 0; transform: translateY(18px); } }
</style>
<div class="opening">
  <h1>Our best bake sale yet</h1>
  <p>$412 raised in 2026</p>
</div>

---

<!-- 6s -->
<style>
  .chart { display: flex; align-items: flex-end; gap: 40px; height: 300px; margin-top: 40px; border-bottom: 2px solid var(--s-hairline-strong); }
  .chart b { display: block; width: 88px; background: var(--s-ink); transform-origin: bottom; animation: chart-rise .9s cubic-bezier(.2,.7,.2,1) both; }
  .chart b.hot { background: var(--s-accent); animation-delay: 1.4s; }
  @keyframes chart-rise { from { transform: scaleY(0); } }
</style>
<h2 style="margin: 0; font-size: 48px">Sales came back after 2023</h2>
<div class="chart" role="img" aria-label="Sales rose from $204 in 2021 to $412 in 2026">
  <b style="height: 40%; animation-delay: .1s"></b>
  <b style="height: 42%; animation-delay: .3s"></b>
  <b style="height: 41%; animation-delay: .5s"></b>
  <b style="height: 60%; animation-delay: .7s"></b>
  <b style="height: 74%; animation-delay: .9s"></b>
  <b class="hot" style="height: 84%"></b>
</div>
```

Animation rules:

- Animate with CSS `@keyframes` or `element.animate()`, and use `animation-fill-mode: both`. **No SVG SMIL `<animate>`.**
- **Write the base style as the final state** and put the starting state in `from` keyframes. Without the player, and in print, scenes show their final state.
- Each scene's `<style>` is automatically scoped to that scene, so matching `:root`, `html`, `body`, or `.scene` does nothing. Set CSS variables on a class inside the scene or use the theme's `--s-*` variables.
- `@keyframes`, `@property`, and `@font-face` are **global** across scenes. Give keyframes unique names in every scene.
- If using `element.animate()`, wrap it in `if (document.documentElement.classList.contains("player"))` and create animations on load.
- Use SVG for charts and diagrams. Keep copy short. Support light and dark with theme variables.
- Links to `#3` open scene 3, `#t=12` opens at 12 seconds, and a heading anchor opens its scene. Never give your own element `class="scene"`.

## Editing and sharing

- To change an existing artifact, call `read` to get the live version and exact text, then `edit` with that `base_version`. Prefer `edits` over resending whole files.
- Include a short `note` such as `Clarify the route` or `Fix mobile spacing`.
- After editing, confirm `warnings` is empty. The link never changes; earlier versions remain available with `list_versions` and `rollback`.
- To fix a styling issue in a dark/light theme, edit the CSS to use `var(--s-*)` or `light-dark()` — never force one mode unless the user asked for it.
- Sharing stays private by default. `share` is for named people; `set_visibility` widens access and needs the user to click the returned `confirm_url`. Report the link and who can open it.

## Final self-check

Before you return the link, verify:

- [ ] The artifact answers the brief with real, specific copy and no lorem ipsum or placeholder links.
- [ ] The format is the simplest one that fits; the title is short and specific.
- [ ] Layout works at 375px wide and on desktop; no fixed-width containers or horizontal overflow.
- [ ] Light and dark both look right; colors come from theme variables or `light-dark()`.
- [ ] No external fonts, scripts, images, styles, or `fetch` calls; all paths are relative.
- [ ] Charts and icons are inline SVG using theme colors; no emoji as icons.
- [ ] Markdown has no front matter; slides are short; sheet rows are valid; animation keyframes are unique and base styles are final states.
- [ ] Source files contain no secrets or private notes.
- [ ] `warnings` from `create` or `edit` is empty.
- [ ] The user got the URL, its visibility, and the `confirm_url` if they asked to widen access.
