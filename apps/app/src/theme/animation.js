/*
 * Plays animation scenes. A copy is saved into each one when it is rendered.
 * It runs in <head>, so .player is there before the scenes' own scripts and the first paint.
 *
 * The player owns the timeline. All CSS and WAAPI animations are paused with
 * document.getAnimations() and their currentTime is set from the scene's start.
 * The current scene's animations then run on the browser's clock; the player syncs
 * only on seek and at scene changes (DESIGN.md, "Animations").
 */
(() => {
  // Material Icons SkipPrevious, PlayArrow, Pause and SkipNext (Apache 2.0).
  const PREVIOUS_ICON = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z" fill="currentColor"/></svg>`;
  const PLAY_ICON = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>`;
  const PAUSE_ICON = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" fill="currentColor"/></svg>`;
  const NEXT_ICON = `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" fill="currentColor"/></svg>`;
  const root = document.documentElement;
  root.classList.add("player");

  let scenes = [];
  let scenesEl = null;
  let starts = [];
  let durations = [];
  let total = 0;
  // offset: how far into its scene, in ms, an animation started that a script made after load.
  let entries = []; // { anim, scene, offset }
  let settled = false; // after load, new animations start where they are instead of jumping
  let nav, scrub, timeEl, playButton, previous, next;
  const state = { time: 0, playing: false, scene: -1 };
  const anchor = { time: 0, wall: 0 };
  let raf = 0;
  let printState = null;
  let printCancelled = [];
  // Offsets of CSS animations made late, by element, pseudo-element and name, kept over printing.
  let printOffsets = new Map();

  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const fmt = (seconds) => {
    const s = Math.max(0, Math.floor(seconds + 0.0001));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  const sceneAt = (time) => {
    let index = 0;
    for (let i = 0; i < starts.length; i++) if (time >= starts[i]) index = i;
    return index;
  };

  const localMs = (scene) => Math.max(0, state.time - starts[scene]) * 1000;

  /**
   * Adds animations the player hasn't seen, and drops cancelled ones (such as a CSS animation whose
   * class was removed), which would otherwise run again on the next pause() or play().
   * Returns whether anything was added.
   */
  function collectAnimations(reset = false) {
    const offsets = new Map(entries.map((entry) => [entry.anim, entry.offset]));
    entries = reset ? [] : entries.filter((entry) => entry.anim.playState !== "idle");
    const known = new Set(entries.map((entry) => entry.anim));
    let added = false;
    for (const anim of document.getAnimations()) {
      if (known.has(anim)) continue;
      const target = anim.effect?.target;
      if (!(target instanceof Element)) continue;
      const sceneEl = target.closest?.(".scenes > .scene");
      const scene = scenes.indexOf(sceneEl);
      if (scene < 0) continue;
      let offset = offsets.get(anim) ?? 0;
      if (!offsets.has(anim) && settled) {
        // Made late, by a timer or a click: it starts now, in its scene's time.
        if (scene === state.scene) offset = Math.max(0, localMs(scene) - (Number(anim.currentTime) || 0));
        if (!state.playing || scene !== state.scene) anim.pause();
      }
      entries.push({ anim, scene, offset });
      added = true;
    }
    return added;
  }

  /** Picks up animations that a scene's script makes after the player starts. */
  function refreshAnimations() {
    if (!collectAnimations()) return;
    const playing = state.playing;
    if (playing) stopClock();
    applySeek(state.time);
    if (playing) play();
  }

  function setScene(scene) {
    for (let i = 0; i < scenes.length; i++) {
      const active = i === scene;
      scenes[i].classList.toggle("current", active);
      scenes[i].setAttribute("aria-hidden", active ? "false" : "true");
      if ("inert" in scenes[i]) scenes[i].inert = !active;
    }
  }

  /** Pause every animation and set its time from the scene it belongs to. */
  function applySeek(time) {
    collectAnimations();
    time = clamp(time, 0, total);
    state.time = time;
    const scene = sceneAt(time);
    if (scene !== state.scene) {
      state.scene = scene;
      setScene(scene);
    }
    for (const entry of entries) {
      if (entry.anim.playState !== "paused") entry.anim.pause();
      entry.anim.currentTime = localMs(entry.scene) - entry.offset;
    }
    updateUI();
  }

  /** Let the current scene's unfinished animations run on their own. */
  function resumeCurrentScene() {
    for (const entry of entries) {
      if (entry.scene !== state.scene) continue;
      const timing = entry.anim.effect.getComputedTiming();
      if (localMs(entry.scene) - entry.offset < timing.endTime || !Number.isFinite(timing.endTime)) entry.anim.play();
    }
  }

  function updateUI() {
    if (!scrub) return;
    scrub.value = String(Math.round(state.time * 100) / 100);
    scrub.setAttribute("aria-valuetext", `${state.time.toFixed(1)} seconds of ${total.toFixed(1)}`);
    timeEl.textContent = `${fmt(state.time)} / ${fmt(total)}`;
    // Only when it changes: this runs every frame, and a new icon under the pointer cancels its click.
    const label = state.playing ? "Pause" : "Play";
    if (playButton.getAttribute("aria-label") !== label) {
      playButton.innerHTML = state.playing ? PAUSE_ICON : PLAY_ICON;
      playButton.setAttribute("aria-label", label);
    }
    previous.disabled = state.scene <= 0;
    next.disabled = state.scene >= scenes.length - 1;
  }

  function stopClock() {
    state.playing = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  function tick(now) {
    if (!state.playing) return;
    const time = Math.min(total, anchor.time + (now - anchor.wall) / 1000);
    const scene = sceneAt(time);
    if (scene !== state.scene) {
      // Sync at each scene change: exact local time for the new scene, then run it.
      applySeek(time);
      anchor.time = time;
      anchor.wall = now;
      resumeCurrentScene();
    } else {
      state.time = time;
      updateUI();
    }
    if (time >= total) {
      stopClock();
      applySeek(total);
      return;
    }
    raf = requestAnimationFrame(tick);
  }

  function play() {
    if (state.playing) return;
    if (state.time >= total - 0.001) applySeek(0);
    state.playing = true;
    anchor.time = state.time;
    anchor.wall = performance.now();
    applySeek(state.time);
    resumeCurrentScene();
    updateUI();
    raf = requestAnimationFrame(tick);
  }

  function pause() {
    if (!state.playing) return;
    stopClock();
    applySeek(state.time);
  }

  function toggle() {
    if (state.playing) pause();
    else play();
  }

  function seekTo(time) {
    const playing = state.playing;
    if (playing) stopClock();
    applySeek(clamp(time, 0, total));
    if (playing) play();
  }

  function goToScene(index) {
    index = clamp(index, 0, scenes.length - 1);
    const playing = state.playing;
    if (playing) stopClock();
    applySeek(starts[index]);
    if (playing) play();
  }

  /** The scene holding the element with this id (a heading, say), or -1. */
  function sceneOfId(hash) {
    let id = hash;
    try {
      id = decodeURIComponent(id);
    } catch {} // Not encoded properly, so use it as it is.
    const sceneEl = id ? document.getElementById(id)?.closest(".scenes > .scene") : null;
    return sceneEl ? scenes.indexOf(sceneEl) : -1;
  }

  /** A scene is fitted to the stage, so nothing in it should scroll, as a link to an element would. */
  function resetScroll() {
    for (const el of [document.scrollingElement, scenesEl.parentElement, scenesEl, ...scenes]) {
      if (el) el.scrollTop = el.scrollLeft = 0;
    }
    for (const scene of scenes) {
      const inner = scene.querySelector(":scope > .scene-inner");
      if (inner) inner.scrollTop = inner.scrollLeft = 0;
    }
  }

  /**
   * A link ending in #3 opens at scene 3, and one ending in #t=12 at 12 seconds. One to an
   * element, such as a heading, opens at the start of its scene. A number is a scene first.
   */
  function applyHash() {
    const hash = location.hash.slice(1);
    let target = null;
    const sceneNumber = /^(\d+)$/.exec(hash);
    const seconds = /^t=(\d+(?:\.\d+)?)$/.exec(hash);
    if (sceneNumber && Number(sceneNumber[1]) >= 1 && Number(sceneNumber[1]) <= scenes.length) {
      target = starts[Number(sceneNumber[1]) - 1];
    } else if (seconds) {
      target = clamp(Number(seconds[1]), 0, total);
    } else {
      const scene = sceneOfId(hash);
      if (scene >= 0) target = starts[scene];
    }
    if (target === null) return;
    if (state.playing) seekTo(target);
    else applySeek(target);
    resetScroll();
    requestAnimationFrame(resetScroll);
  }

  function init() {
    scenesEl = document.querySelector(".scenes");
    scenes = [...document.querySelectorAll(".scenes > .scene")];
    if (scenes.length === 0 || !scenesEl) return root.classList.remove("player");
    durations = scenes.map((scene) => Number(scene.dataset.duration ?? 5));
    // A scene without data-start starts when the one before it ends.
    starts = [];
    for (let i = 0; i < scenes.length; i++) {
      const start = scenes[i].dataset.start;
      starts.push(start !== undefined ? Number(start) : i === 0 ? 0 : starts[i - 1] + durations[i - 1]);
    }
    total = Math.max(...scenes.map((scene, i) => starts[i] + durations[i]));

    collectAnimations();
    document.body.classList.add("animation-body");
    scenesEl.tabIndex = -1;

    nav = document.createElement("nav");
    nav.className = "player-controls";
    nav.setAttribute("aria-label", "Animation");
    nav.innerHTML =
      `<button type="button" class="prev" aria-label="Previous scene">${PREVIOUS_ICON}</button>` +
      `<button type="button" class="play" aria-label="Play">${PLAY_ICON}</button>` +
      `<button type="button" class="next" aria-label="Next scene">${NEXT_ICON}</button>` +
      `<input type="range" class="scrub" role="slider" aria-label="Time" min="0" max="${total}" step="0.01" value="0">` +
      `<output class="time"></output>` +
      `<span class="animation-hint">Click the animation to use the keys</span>`;
    document.body.append(nav);
    [previous, playButton, next] = nav.querySelectorAll("button");
    scrub = nav.querySelector(".scrub");
    timeEl = nav.querySelector(".time");

    if (window.top !== window) {
      // Printing the page around this one would only print the scene on screen.
      const print = document.createElement("a");
      print.className = "print";
      print.href = location.pathname;
      print.target = "_blank";
      print.rel = "noopener";
      print.textContent = "Open in a new tab to print";
      nav.append(print);
    }

    previous.addEventListener("click", () => goToScene(state.scene - 1));
    next.addEventListener("click", () => goToScene(state.scene + 1));
    playButton.addEventListener("click", toggle);
    scrub.addEventListener("input", () => seekTo(Number(scrub.value)));
    scrub.addEventListener("keydown", (event) => {
      let target = null;
      if (event.key === " " || event.key === "Spacebar") {
        event.preventDefault();
        toggle();
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowDown") target = state.time - 1;
      else if (event.key === "ArrowRight" || event.key === "ArrowUp") target = state.time + 1;
      else if (event.key === "PageDown") target = state.time - 5;
      else if (event.key === "PageUp") target = state.time + 5;
      else if (event.key === "Home") target = 0;
      else if (event.key === "End") target = total;
      else return;
      event.preventDefault();
      seekTo(target);
    });

    // A link to an element in a scene opens that scene, without the browser scrolling to it.
    document.addEventListener("click", (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.('a[href^="#"]');
      if (!link) return;
      const hash = link.getAttribute("href").slice(1);
      if (/^(\d+|t=\d+(?:\.\d+)?)$/.test(hash) || sceneOfId(hash) < 0) return;
      event.preventDefault();
      history.pushState(null, "", `#${hash}`);
      applyHash();
    });

    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target.closest?.("input, textarea, select, video, audio, [contenteditable]")) return;
      if (event.key === " " && target.closest?.("button, summary, a")) return;
      if (event.key === " " || event.key === "Spacebar") {
        event.preventDefault();
        toggle();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        goToScene(state.scene - 1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        goToScene(state.scene + 1);
      } else if (event.key === "Home") {
        event.preventDefault();
        goToScene(0);
      } else if (event.key === "End") {
        event.preventDefault();
        goToScene(scenes.length - 1);
      }
    });

    const checkFocus = () => root.classList.toggle("unfocused", !document.hasFocus());
    addEventListener("focus", checkFocus);
    addEventListener("blur", checkFocus);
    // So that the keys work without a click. The iframe around this page has to allow it (wrapper.ts).
    const takeFocus = () => {
      window.focus();
      scenesEl.focus({ preventScroll: true });
    };

    // Printing shows every scene in its final state, and leaves the player as it was.
    addEventListener("beforeprint", () => {
      if (!printState) printState = { time: state.time, playing: state.playing };
      if (state.playing) stopClock();
      printCancelled = [];
      printOffsets = new Map();
      for (const entry of entries) {
        // The print stylesheet replaces CSS animations, so keep the offsets of late ones to give back.
        if (entry.offset && entry.anim instanceof CSSAnimation && entry.anim.effect?.target) {
          const target = entry.anim.effect.target;
          if (!printOffsets.has(target)) printOffsets.set(target, new Map());
          printOffsets.get(target).set(`${entry.anim.effect.pseudoElement ?? ""}|${entry.anim.animationName}`, entry.offset);
        }
        const end = entry.anim.effect.getComputedTiming().endTime;
        if (Number.isFinite(end)) {
          entry.anim.pause();
          entry.anim.currentTime = end;
        } else if (!(entry.anim instanceof CSSAnimation)) {
          // A repeating element.animate() has no final state: print the base style, which is.
          // (The print stylesheet already turns CSS animations off.)
          entry.anim.cancel();
          printCancelled.push(entry.anim);
        }
      }
    });
    addEventListener("afterprint", () => {
      if (!printState) return;
      const { time, playing } = printState;
      printState = null;
      // Cancelled for printing: pause() brings them back.
      for (const anim of printCancelled) anim.pause();
      printCancelled = [];
      // The print stylesheet turned CSS animations off, so find their replacements.
      // They replace ones the player already had, so they don't count as made late.
      const wasSettled = settled;
      settled = false;
      collectAnimations(true);
      settled = wasSettled;
      for (const entry of entries) {
        if (!(entry.anim instanceof CSSAnimation)) continue;
        const key = `${entry.anim.effect?.pseudoElement ?? ""}|${entry.anim.animationName}`;
        const offset = printOffsets.get(entry.anim.effect?.target)?.get(key);
        if (offset !== undefined) entry.offset = offset;
      }
      printOffsets = new Map();
      applySeek(time);
      if (playing) play();
    });

    applySeek(0);
    applyHash();
    addEventListener("hashchange", applyHash);
    root.classList.add("ready");
    setTimeout(refreshAnimations, 0);
    addEventListener("load", () => {
      refreshAnimations();
      // Animations made later, by a timer, a click or a class change, are found by
      // animationstart (CSS) and a light check (element.animate()), and start where they are.
      settled = true;
      document.addEventListener("animationstart", () => {
        if (!printState) collectAnimations();
      }, true);
      setInterval(() => {
        if (!printState) collectAnimations();
      }, 250);
    });
    if (window.top !== window) takeFocus();
    setTimeout(checkFocus, 300);
  }

  addEventListener("DOMContentLoaded", init);
})();
