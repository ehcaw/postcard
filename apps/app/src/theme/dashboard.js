/*
 * The dashboard at /dashboard (dashboard.ts). It runs in our own page, not in artifacts.
 * Clicking a row shows it in the details panel, fetched from /dashboard/<id>. ↑ and ↓ move between
 * rows, Enter opens one, / searches. Copy and Delete work from a row or the panel; Delete asks first.
 */
(() => {
  const rows = document.querySelector(".rows");
  const inspector = document.querySelector(".inspector");
  const share = document.querySelector("#share");
  const search = document.querySelector(".search input");
  const confirm = document.querySelector("#confirm");
  const toast = document.querySelector("#toast");
  const wide = matchMedia("(min-width: 901px)");
  let timer;
  let pending;
  let loading = 0;

  function say(text) {
    toast.hidePopover();
    toast.showPopover();
    toast.textContent = text;
    clearTimeout(timer);
    timer = setTimeout(() => toast.hidePopover(), 5000);
  }

  const visible = () => [...rows.querySelectorAll(".row:not([hidden])")];
  const selected = () => rows.querySelector('.row[aria-selected="true"]');
  const open = (row) => (location.href = row.querySelector(".title").href);

  async function load(id, query = "") {
    const ticket = ++loading;
    try {
      const res = await fetch(`/dashboard/${id}${query}`);
      const data = await res.json();
      if (ticket !== loading) return null;
      if (!res.ok) say(data.note);
      return res.ok ? data : null;
    } catch {
      if (ticket === loading) say("That didn't load. Check your connection.");
      return null;
    }
  }

  function show(data, keepPreview = false) {
    // Moving an iframe reloads it, so a preview that stays is kept where it is.
    const kept = keepPreview && inspector.querySelector(".preview");
    if (kept) {
      while (kept.nextSibling) kept.nextSibling.remove();
      kept.insertAdjacentHTML("afterend", data.inspector);
    } else {
      inspector.innerHTML = data.inspector;
    }
    inspector.hidden = false;
    share.innerHTML = data.share;
    for (const [key, n] of Object.entries(data.counts)) {
      const count = document.querySelector(`.side [data-count="${key}"] span`);
      if (count) count.textContent = n;
    }
  }

  async function select(row, { focus = false } = {}) {
    if (!row) return;
    const before = selected();
    if (before && before !== row) before.setAttribute("aria-selected", "false");
    row.setAttribute("aria-selected", "true");
    if (focus) row.querySelector(".title").focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
    if (!wide.matches || before === row) return;
    const data = await load(row.dataset.id);
    if (data) show(data);
  }

  // After a change in the Share popover, the panel and row show the new access.
  share.addEventListener("postcard:shared", async () => {
    const row = selected();
    const data = row && (await load(row.dataset.id, "?preview=0"));
    if (!data) return;
    show(data, true);
    row.outerHTML = data.row;
  });

  // Groups are counted again after a search or a delete.
  function regroup() {
    for (const group of rows.querySelectorAll(".group")) {
      let count = 0;
      for (let el = group.nextElementSibling; el && !el.classList.contains("group"); el = el.nextElementSibling) {
        if (!el.hidden) count++;
      }
      group.hidden = count === 0;
      group.querySelector("span").textContent = count;
    }
    const left = rows.querySelectorAll(".row").length;
    document.querySelector(".empty").hidden = left > 0;
    document.querySelector(".none").hidden = left === 0 || visible().length > 0;
  }

  rows.addEventListener("click", (event) => {
    const row = event.target.closest(".row");
    if (!row || event.target.closest(".acts")) return;
    // On a narrow screen, from the keyboard, or to a new tab, the title opens the artifact.
    if (event.target.closest(".title") && (!wide.matches || event.detail === 0 || event.metaKey || event.ctrlKey || event.shiftKey)) return;
    event.preventDefault();
    select(row);
  });
  rows.addEventListener("dblclick", (event) => {
    const row = event.target.closest(".row");
    if (row && !event.target.closest(".acts")) open(row);
  });
  rows.addEventListener("focusin", (event) => {
    if (event.target.matches(".title")) select(event.target.closest(".row"));
  });

  addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target === search) {
      if (event.key === "Escape") {
        search.value = "";
        search.dispatchEvent(new Event("input"));
        search.blur();
      } else if (event.key === "ArrowDown" || event.key === "Enter") {
        event.preventDefault();
        select(visible()[0], { focus: true });
      }
      return;
    }
    if (event.target.closest("input, textarea, dialog, [popover]")) return;
    if (event.key === "/") {
      event.preventDefault();
      search.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const list = visible();
      if (list.length === 0) return;
      event.preventDefault();
      const at = list.indexOf(selected());
      const next = event.key === "ArrowDown" ? Math.min(at + 1, list.length - 1) : Math.max(at - 1, 0);
      select(list[next], { focus: true });
    } else if (event.key === "Enter" && !event.target.closest("a, button") && selected()) {
      open(selected());
    }
  });

  search.addEventListener("input", () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    for (const row of rows.querySelectorAll(".row")) {
      const title = row.querySelector(".title").textContent.toLowerCase();
      row.hidden = !words.every((word) => title.includes(word));
    }
    regroup();
  });

  document.querySelector(".app").addEventListener("click", async (event) => {
    const copy = event.target.closest(".copy");
    const remove = event.target.closest(".delete");
    if (copy) {
      try {
        await navigator.clipboard.writeText(copy.value);
        say("Link copied");
      } catch {
        say(`Copy this link: ${copy.value}`);
      }
    } else if (remove) {
      pending = remove.value;
      confirm.querySelector("p").textContent = `Delete “${remove.dataset.title}”? Its link will stop working.`;
      confirm.showModal();
    }
  });

  confirm.addEventListener("close", async () => {
    const id = pending;
    pending = null;
    if (confirm.returnValue !== "delete" || !id) return;
    try {
      const res = await fetch("/dashboard", { method: "POST", body: new URLSearchParams({ delete: id }) });
      const { note } = await res.json();
      if (res.ok || res.status === 404) gone(id);
      say(note);
    } catch {
      say("It may not have been deleted. Reload the page to check.");
    }
  });

  function gone(id) {
    const row = [...rows.querySelectorAll(".row")].find((el) => el.dataset.id === id);
    if (!row) return;
    const list = visible();
    const at = list.indexOf(row);
    const next = list[at + 1] ?? list[at - 1];
    const wasSelected = row === selected();
    for (const key of ["all", row.dataset.visibility]) {
      const count = document.querySelector(`.side [data-count="${key}"] span`);
      if (count) count.textContent = Math.max(0, Number(count.textContent) - 1);
    }
    row.remove();
    regroup();
    if (!wasSelected) return;
    if (next) return select(next, { focus: true });
    inspector.hidden = true;
    inspector.innerHTML = "";
    share.innerHTML = "";
    search.focus();
  }
})();
