/*
 * Sorts a sheet when a heading is selected. A copy is saved into each one when it is rendered.
 * Without it, the sheet is still a table to read.
 */
(() => {
  const table = document.querySelector(".sheet table");
  const body = table.tBodies[0];
  const headings = [...table.tHead.rows[0].cells];
  const original = [...body.rows];
  // Orders 2 before 10, also inside text, which puts dates like 2026-01-31 in order too.
  const { compare } = new Intl.Collator(undefined, { numeric: true, ignorePunctuation: false });
  /** Each column's rows from low to high, made when it is first sorted. */
  const sorted = [];

  function sort(column) {
    if (sorted[column]) return sorted[column];
    const isNumber = headings[column].classList.contains("n");
    const filled = [];
    const blank = [];
    for (const row of original) {
      const text = row.cells[column].textContent.trim();
      const key = isNumber ? parseFloat(text.replace("\u2212", "-").replace(/[^\d.e+-]/gi, "")) : text;
      (key === "" || Number.isNaN(key) ? blank : filled).push({ row, key });
    }
    filled.sort(isNumber ? (a, b) => a.key - b.key : (a, b) => compare(a.key, b.key));
    const rows = (list) => list.map(({ row }) => row);
    return (sorted[column] = { filled: rows(filled), blank: rows(blank) });
  }

  /**
   * Shows the rows in this order, some in each frame. All at once, thousands of rows would freeze a phone
   * for more than half a second. The browser spends that on layout, not on sorting.
   */
  const CELLS_PER_FRAME = 4000;
  let latest = 0;
  function show(rows) {
    keepWidths();
    const turn = ++latest;
    const size = Math.ceil(CELLS_PER_FRAME / headings.length);
    body.replaceChildren(...rows.slice(0, size));
    table.parentElement.scrollTop = 0;
    let shown = size;
    requestAnimationFrame(function more() {
      if (turn !== latest || shown >= rows.length) return;
      body.append(...rows.slice(shown, (shown += size)));
      requestAnimationFrame(more);
    });
  }

  /** Otherwise the columns would change with each batch of rows. */
  function keepWidths() {
    if (table.style.tableLayout) return;
    const widths = headings.map((heading) => heading.getBoundingClientRect().width);
    table.style.width = `${table.getBoundingClientRect().width}px`;
    headings.forEach(({ style }, i) => {
      style.width = `${widths[i]}px`;
      style.maxWidth = "none"; // A wide window may have stretched it past the limit in sheet.css.
    });
    table.style.tableLayout = "fixed";
  }

  /** Low to high, then high to low, then as in the CSV. Rows without a value always go last. */
  const NEXT = { none: "ascending", ascending: "descending", descending: "none" };

  headings.forEach((heading, column) => {
    const button = document.createElement("button");
    button.type = "button";
    button.append(...heading.childNodes);
    if (!button.textContent.trim()) button.setAttribute("aria-label", `Column ${column + 1}`);
    heading.append(button);
    heading.ariaSort = "none";

    button.addEventListener("click", () => {
      const direction = NEXT[heading.ariaSort];
      for (const other of headings) other.ariaSort = "none";
      heading.ariaSort = direction;
      let rows = original;
      if (direction !== "none") {
        const { filled, blank } = sort(column);
        rows = [...(direction === "ascending" ? filled : filled.toReversed()), ...blank];
      }
      show(rows);
    });
  });
})();
