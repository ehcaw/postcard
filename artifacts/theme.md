# The default theme

`create` applies this theme unless the call says `theme: "none"`. It makes plain HTML look good with no CSS, and gives agents a few classes for bigger pages. Our own pages (viewer, sign-in, access denied) use it too, with a few additions in `apps/app/src/page.ts`.

Files: `apps/app/src/theme/`. The agent's cheat sheet is in the `create` description in `apps/app/src/mcp.ts`. Update it when a class changes.

## Look

Ink on warm paper: flat, editorial, and quiet. The colors, shapes, and type scale follow a style reference based on Cursor's site.

- **Light and dark.** Every page has both and follows the device, or the button above the artifact. `<html data-theme="dark">` or `"light"` fixes one. Print is always light. The reference is light only, so the dark colors are ours.
- **Two fonts:** Aileron for all text (`--s-font`), and [Paper Mono](https://paper.design/mono) for code only (`--s-font-mono`). The reference uses CursorGothic and Berkeley Mono, which are commercial fonts.
- **Headings are regular weight,** with tighter letter spacing as they grow. Never bold.
- **4px corners** on everything. No pills.
- **Orange is for links and emphasis,** never for fills. Green and red are for small labels.
- **No** serifs, gradients, or glows. Depth comes from hairline borders. `s-lift` adds the one soft shadow.

In light mode, muted, green, red, and orange text are darker than in the reference, so they pass 4.5:1 contrast on the page and on cards.

## How it works

- The CSS, fonts, and font license are copied into `_theme/` in each version. Later theme changes don't alter published pages.
- Element styles use `:where()`, so any CSS in the page overrides them.
- `theme.js` makes pages follow the light and dark button ([DESIGN.md](../DESIGN.md), "Formats"). `toggle.js` is the button itself, and is only in our own page.
- Colors use `light-dark(light, dark)`. Pages should use the variables, so both modes stay readable.
- Slideshows also get `slides.css` and `slides.js`, sheets get `sheet.css` and `sheet.js`, and animations get `animation.css` and `animation.js`. Unlike the theme, `edit` writes these again each time.
- Reading width is 800px. `<body class="s-wide">` gives 1300px.

## Classes

| Use | Classes |
|---|---|
| Layout | `s-wide`, `s-section`, `s-grid` (`--s-col` sets the minimum column width), `s-row`, `s-nav`, `s-center` |
| Text | `s-display`, `s-lead`, `s-muted` |
| Buttons | `s-btn`, `s-btn-ghost`, `s-lg` |
| Components | `s-card`, `s-lift`, `s-stat`, `s-tag`, `s-tag-green`, `s-tag-red`, `s-tag-accent`, `s-badge` |

## Font sources

The `aileron-*.woff2` files are Aileron 1.102 by Sora Sagano ([dotcolon.net](http://www.dotcolon.net)), whose font files state "No Rights Reserved." They were converted from the `.otf` files with fontTools, with no glyphs removed.

- Only Regular, Italic, SemiBold, and SemiBold Italic are included. Weights of 500 and up use SemiBold.
- Aileron has no arrows, check mark, or Cyrillic. Those use a system font.

`paper-mono.woff2` is `fonts/webfonts/PaperMono[wght].woff2` from [paper-design/paper-mono](https://github.com/paper-design/paper-mono) at commit `d243f64` (2026-11-16), under the SIL Open Font License 1.1.
