/*
 * Follows the light and dark button above the artifact. A copy is saved into each one when it is published.
 * It runs in <head>, so that the page never shows in the wrong mode first.
 */
(() => {
  const root = document.documentElement;
  // The page's author fixed one mode.
  if (root.dataset.theme || window.parent === window) return;

  /** Anything but "light" or "dark" follows the device. */
  function show(mode) {
    if (mode === "light" || mode === "dark") root.dataset.theme = mode;
    else delete root.dataset.theme;
  }
  show(window.name.replace(/^theme-/, ""));
  addEventListener("message", (event) => {
    if (event.source === window.parent && typeof event.data?.postcardTheme === "string") show(event.data.postcardTheme);
  });
})();
