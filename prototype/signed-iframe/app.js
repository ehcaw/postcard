// Runs every automatic check and renders the results. No external code.
import { IMPORTED, fetchOk, loadImage, succeeds } from "./lib/util.js";

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- context

const tokenMatch = /^\/t\/([^/]+)\//.exec(location.pathname);
let exp = null;
try {
  const body = tokenMatch[1].split(".")[0].replaceAll("-", "+").replaceAll("_", "/");
  exp = JSON.parse(atob(body + "=".repeat((4 - (body.length % 4)) % 4))).exp;
} catch {}

function renderWhere() {
  const left = exp ? Math.round(exp - Date.now() / 1000) : null;
  const tokenText = left === null ? "unknown" : left > 0 ? `expires in ${left}s` : `expired ${-left}s ago`;
  $("where").textContent = `Origin ${location.origin} · token ${tokenText} · ${navigator.userAgent}`;
}
renderWhere();
setInterval(renderWhere, 1000);

// ---------------------------------------------------------------- automatic checks

const checks = [
  ["Inline script runs", "pass", async () => window.__inlineRan === true],
  ["Module imports a relative module", "pass", async () => IMPORTED === true],
  ["Relative stylesheet applies", "pass", async () =>
    getComputedStyle($("where")).outlineColor === "rgb(1, 2, 3)"],
  ["Font loads from a path relative to the CSS", "pass", async () => {
    await document.fonts.load('700 16px "ProtoInter"');
    return [...document.fonts].some((f) => f.family.replaceAll('"', "") === "ProtoInter" && f.status === "loaded");
  }],
  ["Image in a subfolder loads", "pass", () => succeeds(loadImage("assets/logo.png"))],
  ["fetch() of an own file works", "pass", () => succeeds(fetchOk("data.json"))],
  ["Root-relative URL (/assets/logo.png) loses the token", "fail", () => succeeds(loadImage("/assets/logo.png"))],
  ["fetch() to another site", "fail", () => succeeds(fetch("https://example.com/", { mode: "no-cors" }))],
  ["Image from another site", "fail", () => succeeds(loadImage("https://www.google.com/favicon.ico"))],
  ["Script from another site", "fail", () => succeeds(import("https://cdn.jsdelivr.net/npm/lodash-es@4.17.21/lodash.js"))],
];

async function runChecks() {
  const tbody = $("results");
  for (const [name, expected, run] of checks) {
    const tr = document.createElement("tr");
    const result = document.createElement("td");
    tr.append(cell(name), cell(expected === "pass" ? "works" : "blocked"), result);
    tbody.append(tr);
    let ok;
    try { ok = await run(); } catch { ok = false; }
    const asExpected = ok === (expected === "pass");
    result.textContent = `${ok ? "works" : "blocked"} ${asExpected ? "✓" : "✗ UNEXPECTED"}`;
    result.className = asExpected ? "pass" : "fail";
  }
}

function cell(text) {
  const td = document.createElement("td");
  td.textContent = text;
  return td;
}

// ---------------------------------------------------------------- storage

const now = () => new Date().toISOString().replace("T", " ").slice(0, 19);
const bump = (prev) => ({ count: (prev?.count ?? 0) + 1, first: prev?.first ?? now() });

const stores = {
  localStorage: async () => {
    const v = bump(JSON.parse(localStorage.getItem("proto") ?? "null"));
    localStorage.setItem("proto", JSON.stringify(v));
    return v;
  },
  sessionStorage: async () => {
    const v = bump(JSON.parse(sessionStorage.getItem("proto") ?? "null"));
    sessionStorage.setItem("proto", JSON.stringify(v));
    return v;
  },
  IndexedDB: () => new Promise((resolve, reject) => {
    const open = indexedDB.open("proto", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", "readwrite");
      const store = tx.objectStore("kv");
      const get = store.get("visits");
      get.onsuccess = () => {
        const v = bump(get.result);
        store.put(v, "visits");
        tx.oncomplete = () => resolve(v);
      };
      tx.onerror = () => reject(tx.error);
    };
  }),
  "cookie (Partitioned)": async () => {
    const m = /(?:^|; )proto=([^;]*)/.exec(document.cookie);
    const v = bump(m ? JSON.parse(decodeURIComponent(m[1])) : null);
    document.cookie = `proto=${encodeURIComponent(JSON.stringify(v))}; Max-Age=31536000; Path=/; Secure; SameSite=None; Partitioned`;
    if (!document.cookie.includes("proto=")) throw new Error("cookie not stored");
    return v;
  },
};

async function runStorage() {
  const tbody = $("storage");
  for (const [name, run] of Object.entries(stores)) {
    const tr = document.createElement("tr");
    try {
      const v = await run();
      tr.append(cell(name), cell(String(v.count)), cell(v.first));
    } catch (e) {
      const td = cell(`blocked: ${e?.name ?? ""} ${e?.message ?? e}`);
      td.className = "fail";
      td.colSpan = 2;
      tr.append(cell(name), td);
    }
    tbody.append(tr);
  }

  const extra = [];
  try { extra.push(`hasStorageAccess: ${await document.hasStorageAccess()}`); } catch { extra.push("hasStorageAccess: n/a"); }
  try { extra.push(`storage.persisted: ${await navigator.storage.persisted()}`); } catch { extra.push("storage.persisted: n/a"); }
  $("storage-extra").textContent = extra.join(" · ");
}

$("clear").addEventListener("click", async () => {
  try { localStorage.clear(); sessionStorage.clear(); } catch {}
  try { indexedDB.deleteDatabase("proto"); } catch {}
  document.cookie = "proto=; Max-Age=0; Path=/; Secure; SameSite=None; Partitioned";
  location.reload();
});

// ---------------------------------------------------------------- manual checks

$("top-nav").addEventListener("click", () => {
  try {
    window.top.location.href = "https://example.com/";
    $("top-nav-out").textContent = "no error thrown (did the page leave?)";
  } catch (e) {
    $("top-nav-out").textContent = `blocked: ${e.name}`;
  }
});

$("download").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["Downloaded from a Shard artifact.\n"], { type: "text/plain" }));
  a.download = "shard-prototype.txt";
  document.body.append(a);
  a.click();
  a.remove();
});

$("late").addEventListener("click", async () => {
  try {
    const res = await fetch("late.txt", { cache: "no-store" });
    $("late-out").textContent = `HTTP ${res.status}: ${(await res.text()).trim()}`;
  } catch (e) {
    $("late-out").textContent = `failed: ${e.message}`;
  }
});

await runStorage();
await runChecks();
