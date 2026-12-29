/*
 * Shows a slideshow one slide at a time. A copy is saved into each one when it is rendered.
 * It runs in <head>, so that the class is there before anything is drawn. slides.css does the rest.
 */
(() => {
  const root = document.documentElement;
  // The same condition as in slides.css. Otherwise the slides are one scrolling column.
  const oneAtATime = matchMedia("screen and (min-width: 700px) and (min-height: 420px)");
  root.classList.add("deck");
  // Material Icons ChevronLeft and ChevronRight (Apache 2.0).
  const PREVIOUS_ICON = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z" fill="currentColor"/></svg>`;
  const NEXT_ICON = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" fill="currentColor"/></svg>`;

  addEventListener("DOMContentLoaded", () => {
    const slides = [...document.querySelectorAll(".slides > section")];
    if (slides.length === 0) return root.classList.remove("deck");
    let current = -1;

    const nav = document.createElement("nav");
    nav.className = "slides-nav";
    nav.setAttribute("aria-label", "Slides");
    nav.innerHTML =
      `<button type="button" aria-label="Previous slide">${PREVIOUS_ICON}</button><span role="status"></span>` +
      `<button type="button" aria-label="Next slide">${NEXT_ICON}</button>` +
      `<span class="slides-hint">Click the slide to use the arrow keys</span>`;
    const [previous, next] = nav.querySelectorAll("button");
    const status = nav.querySelector("[role=status]");
    document.body.append(nav);

    if (window.top !== window) {
      // Printing the page around this one would only print the slide on screen.
      const print = document.createElement("a");
      print.href = location.pathname;
      print.target = "_blank";
      print.textContent = "Open in a new tab to print";
      nav.append(print);
    }

    function show(index) {
      index = Math.max(0, Math.min(slides.length - 1, index));
      if (index === current) return;
      for (const media of slides[current]?.querySelectorAll("video, audio") ?? []) media.pause();
      slides[current]?.classList.remove("current");
      current = index;
      const slide = slides[current];
      slide.classList.add("current");
      slide.tabIndex = -1;
      slide.scrollTop = 0;
      status.textContent = `${current + 1} / ${slides.length}`;
      previous.disabled = current === 0;
      next.disabled = current === slides.length - 1;
      // So that the up and down keys scroll a long slide, and screen readers read the new one.
      if (oneAtATime.matches) slide.focus({ preventScroll: true });
    }

    /** Shows the slide with the target of a link such as "#costs". The browser then scrolls to it. */
    function showTarget(hash) {
      let id = hash.slice(1);
      try {
        id = decodeURIComponent(id);
      } catch {} // Not encoded properly, so use it as it is.
      const slide = document.getElementById(id)?.closest(".slides > section");
      if (slide) show(slides.indexOf(slide));
    }

    const atEnd = (slide) => slide.scrollTop + slide.clientHeight >= slide.scrollHeight - 2;
    const atStart = (slide) => slide.scrollTop <= 2;

    previous.addEventListener("click", () => show(current - 1));
    next.addEventListener("click", () => show(current + 1));
    document.addEventListener("click", (event) => {
      const link = event.target.closest?.('a[href^="#"]');
      if (link) showTarget(link.getAttribute("href"));
    });
    document.addEventListener("keydown", (event) => {
      if (!oneAtATime.matches || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target.closest?.("input, textarea, select, video, audio, [contenteditable]")) return;
      const slide = slides[current];
      const key = event.key === " " ? (event.shiftKey ? "PageUp" : "PageDown") : event.key;
      // Space presses a button or opens a <details>.
      if (event.key === " " && event.target.closest?.("button, summary, a")) return;
      if (key === "ArrowRight") show(current + 1);
      else if (key === "ArrowLeft") show(current - 1);
      else if (key === "Home") show(0);
      else if (key === "End") show(slides.length - 1);
      // These scroll a long slide first.
      else if (key === "PageDown" && atEnd(slide)) show(current + 1);
      else if (key === "PageUp" && atStart(slide)) show(current - 1);
      else return;
      event.preventDefault();
    });

    const checkFocus = () => root.classList.toggle("unfocused", !document.hasFocus());
    addEventListener("focus", checkFocus);
    addEventListener("blur", checkFocus);

    // So that arrow keys work without a click. The iframe around this page has to allow it (wrapper.ts).
    const takeFocus = () => {
      window.focus();
      slides[current].focus({ preventScroll: true });
    };
    show(0);
    if (location.hash) showTarget(location.hash);
    if (oneAtATime.matches) takeFocus();
    // An iframe can get its size after this runs, and until then the slides look like a column.
    else oneAtATime.addEventListener("change", takeFocus, { once: true });
    setTimeout(checkFocus, 300);
  });
})();
