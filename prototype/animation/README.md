# Animation player prototype (ticket 39)

Throwaway prototype to decide how the animation player keeps time. Delete this folder in ticket 40.

`index.html` is a hand-written `html` artifact: four scenes, 30 seconds, with text, an SVG bar chart, moving shapes, an `<img>`, a CSS custom property, an SVG `stroke-dashoffset`, a delay, an infinite animation, `element.animate()`, and `animation-fill-mode` both set and unset.

- `player.css` and `player.js` stand in for `_theme/animation.css` and `_theme/animation.js`.
- `index.html` links `_theme/theme.css` and `_theme/theme.js`, which `serve.mjs` maps to `apps/app/src/theme/`.
- `?mode=native` (the default) lets the browser run the current scene's animations, syncing only on seek and at scene changes. `?mode=frame` sets every animation's `currentTime` on every frame, for comparison. Results are in `DESIGN.md` under "Animations".

Run `node prototype/animation/serve.mjs` from the repository root, then open <http://127.0.0.1:4099/>.

Controls: Play/Pause, previous and next scene, a scrub bar with the time. Keys: Space plays or pauses, ←/→ change scene, Home/End go to the first/last scene. On the scrub bar, arrows seek one second, PageUp/PageDown five seconds, Home/End to the ends, and Space plays or pauses.
