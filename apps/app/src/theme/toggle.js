/*
 * The light and dark button in the header of /a/<id> and /dashboard. It runs in our own pages, not in artifacts.
 *
 * Without a choice, everything follows the device. Choosing what the device has anyway clears the choice.
 */
(() => {
  const root = document.documentElement;
  const deviceIsDark = matchMedia("(prefers-color-scheme: dark)");

  document.querySelector(".mode").addEventListener("click", (event) => {
    // The dashboard swaps its preview, so this looks for it each time.
    const frame = document.querySelector("iframe");
    const device = deviceIsDark.matches ? "dark" : "light";
    const next = (root.dataset.theme || device) === "dark" ? "light" : "dark";
    const choice = next === device ? "" : next;

    // Chromium also gives the iframe's color-scheme, inherited from here, to the page inside.
    if (choice) root.dataset.theme = choice;
    else delete root.dataset.theme;
    // WebKit doesn't, so theme.js in the artifact reads the message now, and the name when it opens another page.
    if (frame) {
      frame.name = choice && `theme-${choice}`;
      frame.contentWindow.postMessage({ postcardTheme: choice }, "*");
    }
    document.cookie = `__Host-theme=${choice}; Path=/; Secure; SameSite=Lax; Max-Age=${choice ? 31536000 : 0}`;

    // Gives a slideshow the arrow keys back after a click. With the keyboard, the focus stays on the button.
    if (frame?.autofocus && event.detail > 0) frame.focus();
  });
})();
