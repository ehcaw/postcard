/**
 * The link preview picture of an artifact, at /_og/<id>/<version id>.png (docs/brand.md).
 *
 * It shows the title, the format, the version and its date, next to an outline of the format.
 * The outline never shows the artifact's content. The picture is drawn as SVG and turned into a
 * PNG by resvg, and kept in Cloudflare's cache, keyed by the version.
 */
import { APP_ORIGIN } from "@postcard/shared";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import aileron from "./og/aileron-regular.otf";
import { authorize } from "./permissions";
import type { Format } from "./render";
import { findSession } from "./sessions";

export const OG_FOLDER = "/_og/";
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

/** The name of each format, as the picture and its description show it. */
export const FORMAT_NAMES: Record<Format, string> = { html: "Page", markdown: "Document", slides: "Slides", sheet: "Sheet", animation: "Animation" };

// --- Measuring text with the font's own advance widths ---

/** Advance widths in font units (1000 per em), by code point. Reads the cmap and hmtx tables of the OTF. */
function readAdvances(font: ArrayBuffer): Map<number, number> {
  const view = new DataView(font);
  const tables = new Map<string, number>();
  for (let i = 0, n = view.getUint16(4); i < n; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(...new Uint8Array(font, at, 4));
    tables.set(tag, view.getUint32(at + 8));
  }
  const hhea = tables.get("hhea")!, hmtx = tables.get("hmtx")!, cmap = tables.get("cmap")!;
  const metrics = view.getUint16(hhea + 34);
  const advance = (glyph: number) => view.getUint16(hmtx + 4 * Math.min(glyph, metrics - 1));

  // The Windows Unicode BMP subtable, format 4.
  let sub = -1;
  for (let i = 0, n = view.getUint16(cmap + 2); i < n; i++) {
    const at = cmap + 4 + i * 8;
    if (view.getUint16(at) === 3 && view.getUint16(at + 2) === 1) sub = cmap + view.getUint32(at + 4);
  }
  if (sub < 0 || view.getUint16(sub) !== 4) throw new Error("the font has no format 4 cmap");
  const segments = view.getUint16(sub + 6) / 2;
  const ends = sub + 14, starts = ends + 2 * segments + 2, deltas = starts + 2 * segments, offsets = deltas + 2 * segments;
  const widths = new Map<number, number>();
  for (let s = 0; s < segments; s++) {
    const end = view.getUint16(ends + 2 * s), start = view.getUint16(starts + 2 * s);
    const delta = view.getUint16(deltas + 2 * s), offset = view.getUint16(offsets + 2 * s);
    for (let c = start; c <= end && c !== 0xffff; c++) {
      let glyph: number;
      if (offset === 0) glyph = (c + delta) & 0xffff;
      else {
        glyph = view.getUint16(offsets + 2 * s + offset + 2 * (c - start));
        if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
      }
      if (glyph !== 0) widths.set(c, advance(glyph));
    }
  }
  return widths;
}

const ADVANCES = readAdvances(aileron);

/** Whether the font has every character, so the picture can show the title. Aileron covers Latin only. */
export function canDraw(text: string): boolean {
  for (const char of text) if (!ADVANCES.has(char.codePointAt(0)!) && !/\s/.test(char)) return false;
  return true;
}

/** Width in pixels, ignoring kerning, which only narrows the text. */
function measure(text: string, size: number, tracking = 0): number {
  let units = 0, count = 0;
  for (const char of text) {
    units += ADVANCES.get(char.codePointAt(0)!) ?? 500;
    count++;
  }
  return (units / 1000) * size + tracking * size * count;
}

/**
 * Breaks text into at most `max` lines no wider than `width`. Words that don't fit alone are broken
 * between characters. If the text doesn't fit, the last line ends with an ellipsis.
 */
export function wrap(text: string, size: number, width: number, max: number, tracking = 0): string[] {
  const fits = (line: string) => measure(line, size, tracking) <= width;
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const char of word) {
      if (fits(line + char)) line += char;
      else {
        lines.push(line);
        line = char;
      }
    }
  }
  if (line) lines.push(line);
  if (lines.length <= max) return lines;
  // Whole words where possible, then characters.
  let last = lines[max - 1]!;
  const ellipsis = (line: string) => `${line.replace(/[\s.,;:–—-]+$/, "")}…`;
  while (last.includes(" ") && !fits(ellipsis(last))) last = last.slice(0, last.lastIndexOf(" "));
  while (last && !fits(ellipsis(last))) last = [...last].slice(0, -1).join("");
  return [...lines.slice(0, max - 1), ellipsis(last)];
}

// --- Drawing ---

const INK = "#26251e", SOFT = "#55544d", MUTED = "#6d6c67", CANVAS = "#f7f7f4", SURFACE = "#f2f1ed", RAISED = "#e6e5e0";
const HAIR = `stroke="${INK}" stroke-opacity=".16" stroke-width="1.5"`;
const LEFT = 80, TOP = 72, TEXT_WIDTH = 620;
const TITLE = { size: 68, lineHeight: 74, tracking: -0.025 };

const escapeXml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The small format icons, on a 16 by 16 grid. */
const ICONS: Record<Format, string> = {
  html: "M1.5 2.5h13v11h-13zM1.5 5.5h13",
  markdown: "M3 1.5h7l3 3v10H3zM5.5 7h5M5.5 9.5h5M5.5 12h3",
  slides: "M1.5 3h13v8.5h-13zM8 11.5V14M5 14h6",
  sheet: "M1.5 2.5h13v11h-13zM1.5 6h13M1.5 9.5h13M6 2.5v11",
  animation: "M1.5 2.5h13v11h-13zM6.5 5.5v5l4-2.5z",
};

const LOGO = `<path d="M1 1h22v16H1zM12 4.5v9M14.5 10h6M14.5 13h6" fill="none" stroke="${INK}" stroke-width="1.5"/><path d="M17 4h3.5v3.5H17z" fill="${INK}"/>`;

const bar = (x: number, y: number, w: number, h: number, fill = RAISED, opacity = 1) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${fill}"${opacity < 1 ? ` fill-opacity="${opacity}"` : ""}/>`;

/** Lines of text as bars: a heading, then paragraphs. */
function textBars(x: number, y: number, width: number, pattern: ("heading" | "line" | "short" | "gap")[]): string {
  let out = "";
  for (const kind of pattern) {
    if (kind === "heading") (out += bar(x, y, width * 0.7, 26, INK, 0.8)), (y += 62);
    else if (kind === "gap") y += 18;
    else (out += bar(x, y, kind === "short" ? width * 0.6 : width, 12)), (y += 34);
  }
  return out;
}

/** An outline of the format, on the right. It runs off the right edge. */
function sketch(format: Format): string {
  const x = 760, y = 64, w = 520, h = 560;
  const frame = (fx: number, fy: number, fw: number, fh: number, fill = SURFACE, opacity = 1) =>
    `<rect x="${fx}" y="${fy}" width="${fw}" height="${fh}" rx="4" fill="${fill}" ${HAIR}${opacity < 1 ? ` opacity="${opacity}"` : ""}/>`;
  if (format === "slides") {
    const sw = 500, sh = 281;
    return frame(x + 40, y + 40, sw, sh, SURFACE, 0.5) + frame(x + 20, y + 110, sw, sh, SURFACE, 0.8) + frame(x, y + 180, sw, sh) +
      textBars(x + 48, y + 228, sw - 96, ["heading", "line", "short"]);
  }
  if (format === "animation") {
    // A 16:9 player: a scene with a heading and a shape, then play and a scrubber part way along.
    const pw = 520, ph = 293, py = y + 100, track = py + ph + 36;
    return frame(x, py, pw, ph) + textBars(x + 48, py + 48, 220, ["heading", "line", "short"]) +
      `<circle cx="${x + 390}" cy="${py + 170}" r="54" fill="${RAISED}"/>` +
      `<path d="M${x + 4} ${track - 12}v24l20-12z" fill="${INK}" fill-opacity=".8"/>` +
      bar(x + 48, track - 3, pw - 48, 6) + bar(x + 48, track - 3, (pw - 48) * 0.4, 6, INK, 0.8) +
      `<circle cx="${x + 48 + (pw - 48) * 0.4}" cy="${track}" r="9" fill="${INK}"/>`;
  }
  if (format === "sheet") {
    const rowH = 62, cols = [0, 165, 283, 401, 520];
    let out = frame(x, y, w, h);
    for (let r = 0; r < 8; r++) {
      const ry = y + r * rowH;
      out += `<path d="M${x} ${ry + rowH}h${w}" ${HAIR}/>`;
      for (let c = 0; c < 4; c++) out += bar(x + cols[c]! + 16, ry + 25, (cols[c + 1]! - cols[c]!) * 0.55, 11, r === 0 ? INK : RAISED, r === 0 ? 0.7 : 1);
    }
    for (const c of cols.slice(1, -1)) out += `<path d="M${x + c} ${y}v${h}" ${HAIR}/>`;
    return out;
  }
  // A page and a document look the same: a sheet of text.
  return frame(x, y, w, h) + textBars(x + 52, y + 56, w - 104, ["heading", "line", "line", "short", "gap", "line", "line", "short", "gap", "line"]);
}

export type Card = { title: string; format: Format; meta: string };

/** The picture as SVG, 1200 by 630. Text is in "Aileron", which the renderer is given. */
export function cardSvg({ title, format, meta }: Card): string {
  const name = FORMAT_NAMES[format];
  const tagWidth = 12 + 22 + 10 + measure(name, 22) + 16;
  const lines = wrap(title, TITLE.size, TEXT_WIDTH, 3, TITLE.tracking);
  const firstBaseline = TOP + 40 + 36 + 56;
  const metaBaseline = firstBaseline + (lines.length - 1) * TITLE.lineHeight + 64;
  const titleText = lines
    .map((line, i) => `<tspan x="${LEFT}" y="${firstBaseline + i * TITLE.lineHeight}">${escapeXml(line)}</tspan>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}" font-family="Aileron">
<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="${CANVAS}"/>
${sketch(format)}
<rect x="${LEFT}" y="${TOP}" width="${tagWidth}" height="40" rx="4" fill="none" ${HAIR}/>
<path transform="translate(${LEFT + 12} ${TOP + 9}) scale(1.375)" d="${ICONS[format]}" fill="none" stroke="${SOFT}" stroke-width="1.3"/>
<text x="${LEFT + 44}" y="${TOP + 28}" font-size="22" fill="${SOFT}">${escapeXml(name)}</text>
<text font-size="${TITLE.size}" letter-spacing="${TITLE.tracking * TITLE.size}" fill="${INK}">${titleText}</text>
<text x="${LEFT}" y="${metaBaseline}" font-size="26" fill="${MUTED}">${escapeXml(meta)}</text>
<g transform="translate(${LEFT} ${OG_HEIGHT - TOP - 33}) scale(1.833)">${LOGO}</g>
<text x="${LEFT + 58}" y="${OG_HEIGHT - TOP - 4}" font-size="34" letter-spacing="-.34" fill="${INK}">Postcard</text>
</svg>`;
}

let ready: Promise<void> | undefined;
const fontBuffers = [new Uint8Array(aileron)];

/** The picture as a PNG. */
export async function cardPng(card: Card): Promise<Uint8Array> {
  ready ??= initWasm(resvgWasm).catch((err) => {
    ready = undefined;
    throw err;
  });
  await ready;
  const resvg = new Resvg(cardSvg(card), {
    font: { fontBuffers, defaultFontFamily: "Aileron", loadSystemFonts: false } as never,
    fitTo: { mode: "original" },
  });
  try {
    const image = resvg.render();
    try {
      return image.asPng();
    } finally {
      image.free();
    }
  } finally {
    resvg.free();
  }
}

// --- Serving ---

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Version 7 · Updated Dec 28, 2026", in UTC. */
export function versionLine(number: number, createdAt: number): string {
  const d = new Date(createdAt);
  return `Version ${number} · Updated ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** Where the picture of this version is. The version is in the path, so a new version gets a new picture. */
export const ogImageUrl = (artifactId: string, versionId: string) => `${APP_ORIGIN}${OG_FOLDER}${artifactId}/${versionId}.png`;

const notFound = () => new Response("Not found", { status: 404, headers: { "x-content-type-options": "nosniff" } });

/**
 * Handles /_og/<id>/<version id>.png. It answers only for people who can view the artifact, which for
 * a chat app's crawler means public and unlisted ones. Only the live version is drawn.
 */
export async function handleOgRoute(request: Request, url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  const match = /^\/_og\/([^/]+)\/([^/]+)\.png$/.exec(url.pathname);
  if (!match) return notFound();
  const [, id, versionId] = match as unknown as [string, string, string];
  const session = await findSession(env.DB, request);
  const found = await authorize(env.DB, session?.user ?? null, "view", id);
  if (!found.ok || found.artifact.liveVersionId !== versionId || !canDraw(found.artifact.title)) return notFound();

  // After the access check, so a cached picture is never served to someone who can't view it.
  const cache = caches.default;
  const key = new Request(ogImageUrl(id, versionId));
  const cached = await cache.match(key);
  if (cached) return cached;

  const version = await env.DB
    .prepare("SELECT number, created_at AS createdAt FROM versions WHERE id = ?1 AND artifact_id = ?2")
    .bind(versionId, id)
    .first<{ number: number; createdAt: number }>();
  if (!version) return notFound();
  const png = await cardPng({ title: found.artifact.title, format: found.artifact.format, meta: versionLine(version.number, version.createdAt) });
  const res = new Response(png, {
    headers: {
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      // A version never changes, but the artifact can be made private, so browsers and chat apps keep it for a day only.
      "cache-control": "public, max-age=86400",
      "x-robots-tag": "noindex",
    },
  });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
