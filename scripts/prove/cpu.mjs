#!/usr/bin/env node
// Measures CPU time on Cloudflare for publishing 10 KB, 100 KB, and 1 MB, or for
// small edits to a 1 MB page, or for Markdown of 10, 50, and 100 KB, or for sheets
// of 500 and 2,000 rows, or for uploads
// (DESIGN.md, "CPU time").
//
//   node scripts/prove/cpu.mjs <token file> [runs per size] [create|edit|markdown|sheet|upload|limits]
//
// The token file holds an OAuth access token for /mcp, from an account that can
// create. Access tokens last about 5 minutes, so the file is read again for every call:
// put a new token in it to keep a long run going.
//
// Publishes real artifacts titled "CPU test <size>" to the live site, and reads each
// call's CPU time from `wrangler tail`, which uses wrangler's login. "edit" publishes one
// 1 MB page, then changes one line of it once per run. Every publish and edit counts
// toward the daily limit.
//
// "upload" sends 25 MB in five files per run and publishes them, then publishes 20 small
// uploads next to 30 text files, which makes the most calls to R2 and D1 that a create can.
// Uploads are limited to 200 MB a day, so use at most 7 runs.
//
// "limits" publishes every format at its size limit: one publish for each format per run.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [tokenFile, runs = "6", mode = "create"] = process.argv.slice(2);
if (!tokenFile || !["create", "edit", "markdown", "sheet", "upload", "limits"].includes(mode)) {
  console.error("usage: node scripts/prove/cpu.mjs <token file> [runs per size] [create|edit|markdown|sheet|upload|limits]");
  process.exit(1);
}
const readToken = () => readFileSync(tokenFile, "utf8").trim();
readToken(); // Fails now if there is no such file.
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const KB = 1024;
// The limit is 1 MiB of text per call, so the largest page leaves room for the theme link.
const SIZES = { "10 KB": 10 * KB, "100 KB": 100 * KB, "1 MB": 1023 * KB };
const MARKDOWN_SIZES = { "10 KB": 10 * KB, "50 KB": 50 * KB, "100 KB": 100 * KB };

/** A plausible page: markup, prose, inline styles, and links, all different so nothing is reused. */
function pageOf(bytes) {
  const parts = [`<!doctype html><html><head><title>CPU test</title><style>.x{color:red}</style></head><body>`];
  let size = parts[0].length;
  for (let i = 0; ; i++) {
    const row = `<section class="s-card" id="r${i}"><h2>Row ${i}</h2><p>Some text ${Math.random()} with a <a href="page.html#r${i}">link</a> &amp; <b style="color:#333">bold</b> words.</p><img src="data:," alt="none"></section>\n`;
    if (size + row.length + 14 > bytes) break;
    parts.push(row);
    size += row.length;
  }
  return parts.join("") + "</body></html>";
}

/** The same for Markdown: headings, prose, links, lists, a table, and code. */
function markdownOf(bytes) {
  const parts = ["# CPU test\n\n"];
  let size = parts[0].length;
  for (let i = 0; ; i++) {
    const part = `## Part ${i}\n\nSome text ${Math.random()} with a [link](https://example.com/${i}), **bold**, and \`code\`.\n\n- one ${i}\n- [ ] two\n\n| a | b |\n|---|--:|\n| ${i} | ${i * 2} |\n\n\`\`\`js\nconst x = ${i} < 2;\n\`\`\`\n\n`;
    if (size + part.length > bytes) break;
    parts.push(part);
    size += part.length;
  }
  return parts.join("");
}

const SHEET_SIZES = { "500 rows": 500, "2000 rows": 2000 };

/** A plausible sheet: numbers, dates, and text, some of it in quotes. */
const sheetOf = (rows) =>
  "ID,Product,Date,Amount,Share,Code,City,Notes\n" +
  Array.from({ length: rows }, (_, i) =>
    `${i + 1},"Item ${i % 90}, ""large""",2026-01-${10 + (i % 20)},${(Math.random() * 9000).toFixed(2)},${i % 100}%,SKU-${i * 7},Paris,note ${i}`,
  ).join("\n");

/** The most cells a sheet can have: 2,000 rows of 20 columns, counting the header as one of them. */
const widestSheet = () =>
  Array.from({ length: 2000 }, (_, i) =>
    Array.from({ length: 20 }, (_, c) => (i === 0 ? `Col ${c}` : c % 2 ? (i * c) % 9973 : `v${i % 97}`)).join(","),
  ).join("\n");

/** Markdown with a slide for each part. */
const slidesOf = (bytes) => markdownOf(bytes - 8 * KB).replaceAll("\n## ", "\n---\n\n## ");

/** Markdown with 20 scenes of 10 seconds each, with CSS keyframes and styled HTML. */
const animationOf = (bytes) => {
  const scenes = 20;
  const budget = Math.floor(bytes / scenes) - 160;
  const parts = [];
  for (let i = 0; i < scenes; i++) {
    const style = `<style>.s${i} { animation: rise${i} 1s ease-out both; } @keyframes rise${i} { from { opacity: 0; transform: translateY(2cqh); } }</style>\n`;
    let body = `<!-- 10s -->\n# Scene ${i + 1}\n\n`;
    for (let n = 0; body.length + style.length < budget; n++) {
      const line = `<p class="s${i}">Step ${n + 1} of scene ${i + 1}: ${Math.random()} with <b>more text</b>.</p>\n`;
      if (body.length + style.length + line.length > budget) break;
      body += line;
    }
    parts.push(body + style);
  }
  return parts.join("\n---\n\n");
};

const LIMITS = {
  "HTML 1 MB": () => ["html", "index.html", pageOf(1023 * KB)],
  "Markdown 100 KB": () => ["markdown", "index.md", markdownOf(100 * KB)],
  "slides 100 KB": () => ["slides", "index.md", slidesOf(100 * KB)],
  "animation 100 KB": () => ["animation", "index.md", animationOf(100 * KB)],
  "sheet 2000x8": () => ["sheet", "index.csv", sheetOf(2000)],
  "sheet 2000x20": () => ["sheet", "index.csv", widestSheet()],
};

const createAtLimit = (probe, label, source) => {
  const [format, path, content] = source();
  return callTool(probe, "create", { title: `CPU test ${label}`, format, files: [{ path, content }] });
};

/** Calls one MCP tool. `probe` is a query string that finds the call again in the tail. */
async function callTool(probe, name, args) {
  const res = await fetch(`https://usepostcard.app${probe}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${readToken()}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  if (res.status === 401) throw new Error("the token was refused; it may have expired");
  const url = /https:\/\/usepostcard\.app\/a\/[a-z0-9]+/.exec(text)?.[0];
  // The result is JSON inside JSON, so its quotes may be escaped.
  const version = /\\?"version\\?":\s*\\?"([a-z0-9]+)/.exec(text)?.[1];
  if (!url && name !== "request_upload") console.log(`${name}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return { probe, status: res.status, url, version, text };
}

const create = (probe, label, bytes) =>
  callTool(probe, "create", { title: `CPU test ${label}`, files: [{ path: "index.html", content: pageOf(bytes) }] });

const createMarkdown = (probe, label, bytes) =>
  callTool(probe, "create", {
    title: `CPU test Markdown ${label}`,
    format: "markdown",
    files: [{ path: "index.md", content: markdownOf(bytes) }],
  });

const createSheet = (probe, label, rows) =>
  callTool(probe, "create", {
    title: `CPU test sheet ${label}`,
    format: "sheet",
    files: [{ path: "index.csv", content: sheetOf(rows) }],
  });

/** Requests uploads of these sizes, and sends random files. Returns the IDs, and what to measure. */
async function upload(run, label, sizes) {
  const { text } = await callTool(`/mcp?cpu=request-${label.replaceAll(" ", "")}-${run}`, "request_upload", {
    files: sizes.map((size, i) => ({ filename: `${i}.bin`, size })),
  });
  // The answer may be a server-sent event.
  const line = text.split("\n").find((l) => l.startsWith("data: {"))?.slice(6) ?? text;
  const uploads = JSON.parse(line).result?.structuredContent?.uploads;
  if (!uploads) throw new Error(`request_upload failed: ${text.slice(0, 300)}`);
  const sent = [];
  for (const [i, { upload_url }] of uploads.entries()) {
    const res = await fetch(upload_url, { method: "PUT", body: randomBytes(sizes[i]) });
    if (!res.ok) console.log(`PUT: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    sent.push({ label, probe: new URL(upload_url).pathname, url: res.ok ? "(upload)" : undefined });
  }
  return { ids: uploads.map((u) => u.upload_id), sent };
}

const tail = spawn("pnpm", ["exec", "wrangler", "tail", "shard-app", "--format", "json"], {
  cwd: fileURLToPath(new URL("../../apps/app", import.meta.url)),
  stdio: ["ignore", "pipe", "inherit"],
  detached: true,
});
let buffer = "";
const events = [];
tail.stdout.on("data", (chunk) => {
  buffer += chunk;
  // Events are pretty-printed JSON objects, each closed by a "}" on its own line.
  for (let end; (end = buffer.search(/^\}$/m)) >= 0; buffer = buffer.slice(end + 1)) {
    try { events.push(JSON.parse(buffer.slice(buffer.indexOf("{"), end + 1))); } catch { console.error("unreadable tail event"); }
  }
});

try {
  // Wait until the tail sees traffic, so no publish is missed.
  for (let i = 0; events.length === 0; i++) {
    if (i > 20) throw new Error("wrangler tail shows no events");
    await fetch("https://usepostcard.app/health");
    await sleep(1000);
  }
  const sent = [];
  if (mode === "upload") {
    const page = { path: "index.html", content: "<h1>CPU test</h1>" };
    const asFiles = (ids) => ids.map((upload_id, i) => ({ path: `${i}.bin`, upload_id }));
    const MB = 1024 * KB;
    for (let run = 0; run < Number(runs); run++) {
      // The last one leaves room for the page under the 25 MB limit.
      const large = await upload(run, "PUT 5 MB", [5 * MB, 5 * MB, 5 * MB, 5 * MB, 5 * MB - KB]);
      sent.push(...large.sent);
      sent.push({ label: "publish 25 MB", ...(await callTool(`/mcp?cpu=publish25-${run}`, "create", {
        title: "CPU test uploads 25 MB", theme: "none", files: [page, ...asFiles(large.ids)],
      })) });
      const small = await upload(run, "PUT 1 KB", Array(20).fill(KB));
      sent.push(...small.sent);
      const texts = Array.from({ length: 29 }, (_, i) => ({ path: `t${i}.txt`, content: `${i} ${Math.random()}` }));
      sent.push({ label: "publish 20+30 files", ...(await callTool(`/mcp?cpu=publish20-${run}`, "create", {
        title: "CPU test 20 uploads", files: [page, ...texts, ...asFiles(small.ids)],
      })) });
    }
  } else if (mode !== "edit") {
    const [send, sizes] = { create: [create, SIZES], markdown: [createMarkdown, MARKDOWN_SIZES], sheet: [createSheet, SHEET_SIZES], limits: [createAtLimit, LIMITS] }[mode];
    for (let run = 0; run < Number(runs); run++) {
      for (const [label, bytes] of Object.entries(sizes)) {
        sent.push({ label, ...(await send(`/mcp?cpu=${label.replaceAll(" ", "")}-${run}`, label, bytes)) });
      }
    }
  } else {
    // Leaves room under the 1 MiB limit for the theme link and the edited heading.
    const page = await create("/mcp?cpu=edit-base", "edit 1 MB", 1022 * KB);
    if (!page.url || !page.version) throw new Error("the page to edit wasn't published");
    let { version } = page;
    for (let run = 0; run < Number(runs); run++) {
      // Row 0's heading, so each edit finds the text that the one before left.
      const heading = (n) => `<h2>Row 0${n ? ` edit ${n}` : ""}</h2>`;
      const edit = await callTool(`/mcp?cpu=edit-${run}`, "edit", {
        id: page.url,
        base_version: version,
        edits: [{ path: "index.html", old_text: heading(run), new_text: heading(run + 1) }],
      });
      sent.push({ label: "edit 1 MB", ...edit });
      if (!edit.url || !edit.version) break;
      version = edit.version;
    }
  }
  // Some events arrive late, so wait for all of them, within reason.
  const found = (s) => events.find((e) => e.event?.request?.url?.endsWith(s.probe));
  for (let i = 0; i < 30 && !sent.every(found); i++) await sleep(1000);
  for (const label of new Set(sent.map((s) => s.label))) {
    const mine = sent.filter((s) => s.label === label);
    const seen = mine.map(found).filter(Boolean);
    const cpu = seen.map((e) => e.cpuTime);
    const outcomes = [...new Set(seen.map((e) => e.outcome))].join();
    console.log(`${label.padEnd(9)} published ${mine.filter((s) => s.url).length}/${mine.length}  measured ${cpu.length}  cpu ms: ${cpu.join(" ")}  outcome: ${outcomes}  example: ${mine[0].url}`);
  }
} finally {
  process.kill(-tail.pid);
}
