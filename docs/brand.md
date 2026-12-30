# Brand files

Our logo and pictures. One copy of each is in `apps/app/src/brand/`, and the App Worker serves them to everyone at `https://usepostcard.app/_brand/<name>`.

| File | Use |
|---|---|
| `logo.svg` | The mark, next to the word "Postcard". Takes the text color when it is inline in a page. |
| `icon.svg` | Tab icon. Every page of ours links it. |
| `icon.png` | The same at 180px, for phone home screens and anything that can't show an SVG. |
| `bridge.svg` | The bridge picture. Inline, it follows light and dark mode. As an image file, it is always light. |
| `link-preview.png` | 1200 by 630, for link previews of our own pages, and of artifacts whose title the picture's font can't draw. |

- **In our pages:** `page()` in `apps/app/src/page.ts` adds the icons. Pass `preview: true` to add the link preview, or a `PreviewImage` to use another picture.
- **Artifacts:** public and unlisted artifacts get a picture of their own, drawn by `apps/app/src/og.ts` ([DESIGN.md](../DESIGN.md#link-previews)). It uses the theme's colors, the logo, and `og/aileron-regular.otf`, which is `theme/aileron-regular.woff2` converted with fontTools (`TTFont(...).flavor = None`), because resvg can't read woff2.
- **Inline:** import the SVG as text, as `apps/app/src/landing.ts` does.
- **Adding a file:** list it in `apps/app/src/brand.ts`.

The PNGs are made from the SVGs. After changing one, run `swift scripts/render-brand.swift` from the repo root (macOS only) and commit the result. Browsers keep these files for a week, and chat apps may keep a preview for longer.
