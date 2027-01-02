/*
 * The Share popover on /a/<id> and /dashboard. It runs in our own pages, not in artifacts, and only for the creator.
 * The browser opens and closes the popover. This sends its forms without reloading the artifact.
 */
(() => {
  const popover = document.querySelector("#share");
  const toast = document.querySelector("#toast");
  let queue = Promise.resolve(true);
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

  /**
   * Sends a change. `refocus` finds what gets the focus back once the popover is replaced. Changes are sent
   * one at a time, in order, so a quick second pick (or undoing a mistake) isn't lost.
   */
  function send(url, body, refocus) {
    const sent = queue.then(() => sendNow(url, body, refocus));
    queue = sent;
    return sent;
  }

  async function sendNow(url, body, refocus) {
    try {
      const res = await fetch(url, { method: "POST", body });
      const { note, html } = await res.json();
      if (html) {
        popover.innerHTML = html;
        // The control that had the focus is gone.
        (refocus() ?? popover.querySelector("[name=add]")).focus();
      }
      say(note);
      // The dashboard updates its details panel.
      if (res.ok) popover.dispatchEvent(new Event("postcard:shared"));
      return res.ok;
    } catch {
      say("That may not have been saved. Reload the page to check.");
      return false;
    }
  }

  popover.addEventListener("submit", (event) => {
    event.preventDefault();
    const body = new URLSearchParams(new FormData(event.target, event.submitter));
    send(event.target.action, body, () =>
      popover.querySelector(body.has("visibility") ? "[name=visibility]:checked" : "[name=add]"),
    );
  });

  // Enter in a role picker would send its form as if the first Remove button had been pressed.
  popover.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.matches("select[data-email]")) event.preventDefault();
  });

  // A person's role is sent as soon as it's picked, with no button to press.
  popover.addEventListener("change", async (event) => {
    const picker = event.target.closest("select[data-email]");
    if (!picker) return;
    const { email } = picker.dataset;
    const body = new URLSearchParams({ person: email, role: picker.value });
    const previous = [...picker.options].find((option) => option.defaultSelected)?.value;
    const sent = await send(picker.form.action, body, () =>
      popover.querySelector(`select[data-email="${CSS.escape(email)}"]`),
    );
    // Show what is stored if it wasn't saved, and the popover wasn't replaced.
    if (!sent && picker.isConnected && previous) picker.value = previous;
  });
})();
