/*
 * Animation player prototype. A copy would live in _theme/ and be written for each render.
 * It runs in <head>, so .player is there before the scenes' own scripts and the first paint.
 *
 * The player owns the timeline. All CSS and WAAPI animations are paused with
 * document.getAnimations() and their currentTime is set from the scene's start.
 *
 * Two timing modes, for measuring (ticket 39):
 *   native (default): the browser runs the current scene's animations itself. The player
 *     reads the clock for the controls and syncs all animations only on seek and at scene changes.
 *   frame (?mode=frame): the player sets every animation's currentTime on every animation frame.
 */
(() => {
  const root = document.documentElement;
  root.classList.add("player");

  let scenes = [];
  let starts = [];
  let durations = [];
  let total = 0;
  let entries = []; // { anim, scene, name }
  let nav, scrub, timeEl, playButton, previous, next;
  const state = { time: 0, playing: false, scene: -1, mode: "native" };
  const anchor = { time: 0, wall: 0 };
  let raf = 0;
  const stats = { seekCalls: 0, seekTotal: 0, seekMax: 0 };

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

  function collectAnimations() {
    entries = [];
    for (const anim of document.getAnimations()) {
      const target = anim.effect?.target;
      if (!(target instanceof Element)) continue;
      const sceneEl = target.closest?.(".scene");
      const scene = scenes.indexOf(sceneEl);
      if (scene < 0) continue;
      entries.push({
        anim, scene,
        name: anim.animationName ?? (anim.constructor?.name === "CSSAnimation" ? "css" : "script"),
        target,
      });
    }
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
    const t0 = performance.now();
    time = clamp(time, 0, total);
    state.time = time;
    const scene = sceneAt(time);
    if (scene !== state.scene) {
      state.scene = scene;
      setScene(scene);
    }
    for (const entry of entries) {
      const localMs = Math.max(0, time - starts[entry.scene]) * 1000;
      if (entry.anim.playState !== "paused") entry.anim.pause();
      entry.anim.currentTime = localMs;
    }
    updateUI();
    const elapsed = performance.now() - t0;
    stats.seekCalls++;
    stats.seekTotal += elapsed;
    stats.seekMax = Math.max(stats.seekMax, elapsed);
  }

  /** Native mode: let the current scene's unfinished animations run on their own. */
  function resumeCurrentScene() {
    const localMs = Math.max(0, state.time - starts[state.scene]) * 1000;
    for (const entry of entries) {
      if (entry.scene !== state.scene) continue;
      const timing = entry.anim.effect.getComputedTiming();
      if (localMs < timing.endTime || !Number.isFinite(timing.endTime)) entry.anim.play();
    }
  }

  function updateUI() {
    if (!scrub) return;
    scrub.value = String(Math.round(state.time * 100) / 100);
    scrub.setAttribute("aria-valuetext", `${state.time.toFixed(1)} seconds of ${total.toFixed(1)}`);
    timeEl.textContent = `${fmt(state.time)} / ${fmt(total)}`;
    playButton.textContent = state.playing ? "Pause" : "Play";
    playButton.setAttribute("aria-label", state.playing ? "Pause" : "Play");
    const first = state.scene <= 0;
    const last = state.scene >= scenes.length - 1;
    previous.disabled = first;
    next.disabled = last;
  }

  function stopClock() {
    state.playing = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  function tick(now) {
    if (!state.playing) return;
    const time = Math.min(total, anchor.time + (now - anchor.wall) / 1000);
    if (state.mode === "frame") {
      applySeek(time);
    } else {
      state.time = time;
      const scene = sceneAt(time);
      if (scene !== state.scene) {
        // Sync at each scene change: exact local time for the new scene, then run it.
        applySeek(time);
        anchor.time = time;
        anchor.wall = now;
        resumeCurrentScene();
      } else {
        updateUI();
      }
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
    if (state.mode === "native" && state.time < total) resumeCurrentScene();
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

  function init() {
    scenes = [...document.querySelectorAll(".scenes > .scene")];
    if (scenes.length === 0) return root.classList.remove("player");
    durations = scenes.map((scene) => Number(scene.dataset.duration ?? 5));
    // A scene without data-start starts when the one before it ends.
    starts = [];
    for (let i = 0; i < scenes.length; i++) {
      const start = scenes[i].dataset.start;
      starts.push(start !== undefined ? Number(start) : i === 0 ? 0 : starts[i - 1] + durations[i - 1]);
    }
    total = Math.max(...scenes.map((scene, i) => starts[i] + durations[i]));

    const mode = new URLSearchParams(location.search).get("mode");
    if (mode === "frame") state.mode = "frame";

    collectAnimations();
    document.body.classList.add("animation-body");

    nav = document.createElement("nav");
    nav.className = "player-controls";
    nav.setAttribute("aria-label", "Animation");
    nav.innerHTML =
      `<button type="button" class="prev" aria-label="Previous scene">←</button>` +
      `<button type="button" class="play" aria-label="Play">Play</button>` +
      `<button type="button" class="next" aria-label="Next scene">→</button>` +
      `<input type="range" class="scrub" role="slider" aria-label="Time" min="0" max="${total}" step="0.01" value="0">` +
      `<output class="time"></output>`;
    document.body.append(nav);
    [previous, playButton, next] = nav.querySelectorAll("button");
    scrub = nav.querySelector(".scrub");
    timeEl = nav.querySelector(".time");

    if (window.top !== window) {
      const print = document.createElement("a");
      print.className = "print";
      print.href = location.pathname;
      print.target = "_blank";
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

    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target.closest?.("input, textarea, select, [contenteditable]")) return;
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

    applySeek(0);
    root.classList.add("ready");

    window.__player = {
      play, pause, toggle, seek: seekTo,
      next: () => goToScene(state.scene + 1),
      prev: () => goToScene(state.scene - 1),
      setMode(mode) {
        state.mode = mode === "frame" ? "frame" : "native";
        if (state.playing) { pause(); play(); }
      },
      get time() { return state.time; },
      get playing() { return state.playing; },
      get scene() { return state.scene; },
      get mode() { return state.mode; },
      total, starts, durations, scenes,
      stats,
      resetStats() { stats.seekCalls = 0; stats.seekTotal = 0; stats.seekMax = 0; },
      animations() {
        return entries.map((e) => ({
          scene: e.scene, name: e.name, playState: e.anim.playState,
          currentTime: e.anim.currentTime, target: e.target.tagName,
          className: e.target.getAttribute?.("class") ?? "",
        }));
      },
      drift() {
        const local = Math.max(0, state.time - starts[state.scene]) * 1000;
        return entries.filter((e) => e.scene === state.scene).flatMap((e) => {
          const end = e.anim.effect.getComputedTiming().endTime;
          // A finished finite animation is supposed to stay at its end, not keep the scene's time.
          if (Number.isFinite(end) && local >= end) return [];
          const actual = e.anim.currentTime ?? 0;
          return [{ name: e.name, actual, expected: local, drift: actual - local }];
        });
      },
    };
  }

  addEventListener("DOMContentLoaded", init);
})();
