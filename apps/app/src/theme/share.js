/*
 * The Share popover on /a/<id> and /dashboard. It runs in our own pages, not in artifacts, and only for the creator.
 * The browser opens and closes the popover. This sends its forms without reloading the artifact.
 */
(() => {
  const popover = document.querySelector("#share");
  const toast = document.querySelector("#toast");
  let sending = false;
  let timer;

  function say(text) {
    // Showing it again puts it above the Share popover.
    toast.hidePopover();
    toast.showPopover();
    toast.textContent = text;
    clearTimeout(timer);
    timer = setTimeout(() => toast.hidePopover(), 5000);
  }

  popover.addEventListener("toggle", (event) => {
    // Takes the focus out of the artifact, so that the next click there is noticed below.
    if (event.newState === "open") popover.focus();
  });
  // A click inside the iframe isn't seen here, so the browser doesn't close the popover by itself.
  addEventListener("blur", () => {
    if (document.activeElement === document.querySelector("iframe")) popover.hidePopover();
  });

  popover.addEventListener("click", async (event) => {
    const copy = event.target.closest(".copy");
    if (!copy) return;
    try {
      await navigator.clipboard.writeText(copy.value);
      say("Link copied");
    } catch {
      say(`Copy this link: ${copy.value}`);
    }
  });

  popover.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (sending) return;
    sending = true;
    const body = new URLSearchParams(new FormData(event.target, event.submitter));
    try {
      const res = await fetch(event.target.action, { method: "POST", body });
      const { note, html } = await res.json();
      if (html) {
        popover.innerHTML = html;
        // The button that had the focus is gone.
        popover.querySelector(body.has("visibility") ? "[name=visibility]:checked" : "[name=add]").focus();
      }
      say(note);
      // The dashboard updates its details panel.
      if (res.ok) popover.dispatchEvent(new Event("postcard:shared"));
    } catch {
      say("That may not have been saved. Reload the page to check.");
    } finally {
      sending = false;
    }
  });
})();
