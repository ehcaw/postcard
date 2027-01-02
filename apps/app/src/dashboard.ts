/**
 * The dashboard at /dashboard: the signed-in person's own artifacts, and those shared with them (DESIGN.md, "Dashboard").
 *
 * A sidebar filters by who can open them, the list groups them by when they last changed, and a
 * panel shows the selected one with its link, Share popover and Delete button. theme/dashboard.js
 * swaps the panel without reloading, from GET /dashboard/<id>, and sends deletes to POST /dashboard.
 */
import { ENTRY_PATH, IFRAME_SANDBOX, importTokenPrivateKey, json, signToken } from "@postcard/shared";
import { deleteArtifact } from "./delete";
import { shareUrl } from "./library";
import { loginPath } from "./login";
import { escapeHtml, hashScript, message, page, STYLE } from "./page";
import { VISIBILITIES, type Role, type Visibility } from "./permissions";
import type { Format } from "./render";
import { findSession } from "./sessions";
import { panel } from "./share-panel";
import { listGrants } from "./sharing";
import dashboardJs from "./theme/dashboard.js";
import shareJs from "./theme/share.js";
import toggleJs from "./theme/toggle.js";
import type { User } from "./users";
import { chosenMode, logoLink, MODE_BUTTON } from "./wrapper";

const PAGE_SIZE = 50;
const MAX_BODY_BYTES = 1024;
const WEEK = 7 * 24 * 60 * 60 * 1000;

const FORMATS: Record<Format, string> = { html: "Page", markdown: "Document", slides: "Slideshow", sheet: "Spreadsheet", animation: "Animation" };
const FORMAT_ICONS: Record<Format, "page" | "doc" | "slides" | "sheet" | "animation"> = { html: "page", markdown: "doc", slides: "slides", sheet: "sheet", animation: "animation" };
const VISIBILITY: Record<Visibility, string> = { private: "Private", unlisted: "Anyone with the link", public: "Public" };
const ROLES: Record<Role, string> = { editor: "Editor", viewer: "Viewer" };
const VISIBILITY_SHORT: Record<Visibility, string> = { private: "Private", unlisted: "Link", public: "Public" };

// Material Icons, 24px.
const PATHS = {
  page: "M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm-5 14H4v-4h11v4zm0-5H4V9h11v4zm5 5h-4V9h4v9z",
  doc: "M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V5h14v14zM7 7h10v2H7zm0 4h10v2H7zm0 4h7v2H7z",
  slides: "M10 8v8l5-4-5-4zm9-5H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V5h14v14z",
  sheet: "M20 3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM8 19H4v-4h4v4zm0-6H4V9h4v4zm6 6h-4v-4h4v4zm0-6h-4V9h4v4zm6 6h-4v-4h4v4zm0-6h-4V9h4v4z",
  animation: "M15 2c-2.71 0-5.05 1.54-6.22 3.78-1.28.67-2.34 1.72-3 3C3.54 9.95 2 12.29 2 15c0 3.87 3.13 7 7 7 2.71 0 5.05-1.54 6.22-3.78 1.28-.67 2.34-1.72 3-3C20.46 14.05 22 11.71 22 9c0-3.87-3.13-7-7-7zM9 20c-2.76 0-5-2.24-5-5 0-1.12.37-2.16 1-3 0 3.87 3.13 7 7 7-.84.63-1.88 1-3 1zm3-3c-2.76 0-5-2.24-5-5 0-1.12.37-2.16 1-3 0 3.86 3.13 6.99 7 7-.84.63-1.88 1-3 1zm4.7-3.3c-.53.19-1.1.3-1.7.3-2.76 0-5-2.24-5-5 0-.6.11-1.17.3-1.7.53-.19 1.1-.3 1.7-.3 2.76 0 5 2.24 5 5 0 .6-.11 1.17-.3 1.7zM19 12c0-3.86-3.13-6.99-7-7 .84-.63 1.87-1 3-1 2.76 0 5 2.24 5 5 0 1.12-.37 2.16-1 3z",
  shared: "M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z",
  editor: "M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34a.996.996 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z",
  viewer: "M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z",
  all: "M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z",
  private: "M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zM9 6c0-1.66 1.34-3 3-3s3 1.34 3 3v2H9V6zm9 14H6V10h12v10z",
  unlisted: "M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z",
  public: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z",
  search: "M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z",
  copy: "M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z",
  delete: "M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5l-1-1h-5l-1 1H5v2h14V4h-3.5z",
  open: "M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z",
  share: "M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z",
  logout: "M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z",
};
const icon = (name: keyof typeof PATHS, size = 16) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${PATHS[name]}"/></svg>`;

const CSS = `${STYLE}
.app { flex: 1; min-height: 0; display: flex; font-size: 13px; }
.app svg { flex: none; display: block; }
kbd { padding: 0 5px; border: 1px solid var(--s-hairline); border-radius: 3px; font: 11px/16px var(--s-font); color: var(--s-ink-muted); }
.icon { width: 28px; min-height: 28px; padding: 0; background: transparent; color: var(--s-ink-muted); }
.icon:hover { background: var(--s-raised); color: var(--s-ink); opacity: 1; }

.side { flex: none; display: flex; flex-direction: column; gap: 2px; width: 208px; padding: 12px 8px; border-right: 1px solid var(--s-hairline-soft); background: var(--s-surface); }
.side .logo { display: flex; align-items: center; gap: 8px; padding: 0 8px 12px; color: var(--s-ink); }
.side .logo svg { width: 24px; height: 18px; }
.side nav { display: flex; flex-direction: column; gap: 2px; }
.side nav a { display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 8px; border-radius: var(--s-radius); color: var(--s-ink-soft); white-space: nowrap; }
.side nav a:hover { background: var(--s-raised); text-decoration: none; }
.side nav a[aria-current] { background: var(--s-raised); color: var(--s-ink); }
.side nav svg { color: var(--s-ink-muted); }
.side nav hr { margin: 6px 8px; border: 0; border-top: 1px solid var(--s-hairline-soft); }
.side nav span { margin-left: auto; color: var(--s-ink-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.me { display: flex; align-items: center; gap: 4px; margin-top: auto; padding-left: 8px; color: var(--s-ink-muted); font-size: 12px; }
.me > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.me form { display: contents; }
.me .mode { width: 28px; min-height: 28px; padding: 0; background: transparent; color: var(--s-ink-muted); }
.me .mode:hover { background: var(--s-raised); color: var(--s-ink); opacity: 1; }

.list { flex: 1; min-width: 0; max-width: none; margin: 0; padding: 0; overflow-y: auto; overflow-wrap: normal; }
.bar { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 12px; height: 44px; padding: 0 16px; border-bottom: 1px solid var(--s-hairline-soft); background: var(--s-canvas); }
.bar h1 { flex: 1; margin: 0; font-size: 13px; line-height: 20px; letter-spacing: 0; }
.search { display: flex; align-items: center; gap: 6px; width: 200px; height: 28px; margin: 0; padding: 0 6px 0 8px; border: 1px solid var(--s-hairline); border-radius: var(--s-radius); color: var(--s-ink-muted); font-weight: 400; }
.search input { flex: 1; min-width: 0; min-height: 0; padding: 0; border: 0; background: none; font-size: 13px; outline: none; }
.search input::-webkit-search-cancel-button { display: none; }
.search:focus-within { border-color: var(--s-hairline-strong); }
.group { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 16px; border-bottom: 1px solid var(--s-hairline-soft); background: var(--s-surface); color: var(--s-ink-soft); font-size: 12px; }
.group span { color: var(--s-ink-muted); }
.row { display: flex; align-items: center; gap: 12px; height: 36px; padding: 0 12px 0 16px; border-bottom: 1px solid var(--s-hairline-soft); cursor: default; }
.row:hover, .row[aria-selected="true"] { background: var(--s-surface); }
.row > svg { color: var(--s-ink-muted); }
.row .title { flex: 1; min-width: 0; overflow: hidden; color: var(--s-ink); text-overflow: ellipsis; white-space: nowrap; }
.row .title:hover { text-decoration: none; }
.row .vis, .row .when { flex: none; color: var(--s-ink-muted); font-size: 12px; white-space: nowrap; }
.row .vis { display: flex; align-items: center; gap: 4px; width: 64px; }
.row .when { width: 84px; text-align: right; }
.row .down { color: var(--s-red); }
.row .acts { display: flex; gap: 2px; }
.row .icon { width: 24px; min-height: 24px; }
@media (hover: hover) and (min-width: 901px) { .row:not(:hover, [aria-selected="true"]) .acts { visibility: hidden; } }
.row[hidden], .group[hidden] { display: none; }
.empty, .none { padding: 48px 16px; color: var(--s-ink-muted); text-align: center; }
.more { display: block; padding: 12px 16px; font-size: 13px; }

.inspector { flex: none; width: 340px; padding: 16px; overflow-y: auto; border-left: 1px solid var(--s-hairline-soft); background: var(--s-surface); }
.preview { position: relative; height: 193px; margin-bottom: 16px; overflow: hidden; border: 1px solid var(--s-hairline); border-radius: var(--s-radius); background: var(--s-canvas); }
.preview iframe { display: block; width: 1232px; max-width: none; height: 772px; border: 0; transform: scale(.25); transform-origin: 0 0; pointer-events: none; }
.preview a { position: absolute; inset: 0; }
.preview a:focus-visible { outline-offset: -2px; }
.inspector h2 { margin: 0 0 12px; font-size: 16px; line-height: 24px; letter-spacing: 0; overflow-wrap: anywhere; }
.inspector .down { margin: -4px 0 12px; color: var(--s-red); font-size: 12px; }
.inspector dl { display: grid; grid-template-columns: 96px 1fr; margin: 0; font-size: 12px; line-height: 28px; }
.inspector dt { font-weight: 400; color: var(--s-ink-muted); }
.inspector dd { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--s-ink); }
.inspector dd svg { color: var(--s-ink-muted); }
.inspector .link { display: flex; align-items: center; gap: 8px; height: 32px; margin: 12px 0; padding: 0 2px 0 8px; border: 1px solid var(--s-hairline); border-radius: var(--s-radius); }
.inspector .link code { flex: 1; min-width: 0; padding: 0; overflow: hidden; background: none; color: var(--s-ink-muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.inspector .actions { display: flex; gap: 8px; }
.inspector .actions > :not(.icon) { min-height: 32px; padding: 4px 12px; gap: 6px; font-size: 13px; }
.inspector .actions .delete { width: 32px; min-height: 32px; margin-left: auto; }

#share { inset: 52px 16px auto auto; }
#confirm { width: min(360px, 100% - 32px); padding: 16px; border: 1px solid var(--s-hairline); border-radius: var(--s-radius); background: var(--s-canvas); color: var(--s-ink); box-shadow: var(--s-shadow); font-size: 14px; }
#confirm::backdrop { background: rgb(0 0 0 / .24); }
#confirm p { margin: 0 0 16px; color: var(--s-ink); overflow-wrap: anywhere; }
#confirm .end { display: flex; justify-content: flex-end; gap: 12px; }
#confirm button { min-height: 32px; padding: 4px 12px; }

@media (max-width: 900px) { .inspector { display: none; } }
@media (max-width: 640px) {
  .app { flex-direction: column; }
  .side { flex-direction: row; flex-wrap: wrap; align-items: center; width: auto; padding: 8px 8px 0; border-right: 0; border-bottom: 1px solid var(--s-hairline-soft); }
  .side .logo { padding: 0 8px; }
  .side nav hr { display: none; }
  .side nav { order: 1; flex-direction: row; width: calc(100% + 16px); margin: 8px -8px 0; padding: 0 8px 8px; overflow-x: auto; }
  .me { margin: 0 0 0 auto; }
  .bar { position: static; }
  .search { width: 140px; }
  .row .vis { display: none; }
  .row .when { width: auto; }
}
@media (pointer: coarse) { .search input { font-size: 16px; } }`;

type Row = {
  id: string;
  title: string;
  format: Format;
  visibility: Visibility;
  createdAt: number;
  updatedAt: number;
  number: number | null;
  takenDown: number;
  takedownReason: string | null;
  contentId: string;
  versionId: string;
  /** Only for artifacts shared with the person: their grant, and who made it. */
  role: Role | null;
  owner: string | null;
};

/** A filter in the sidebar. Null is all of the person's own artifacts. */
type Show = Visibility | "shared" | null;
type Counts = Record<Visibility | "all" | "shared", number>;

const COLUMNS = `a.id, a.title, a.format, a.visibility, a.created_at AS createdAt,
  COALESCE(v.created_at, a.created_at) AS updatedAt, v.number,
  a.taken_down_at IS NOT NULL AS takenDown, a.takedown_reason AS takedownReason,
  a.content_id AS contentId, a.current_version_id AS versionId`;
const MINE = `NULL AS role, NULL AS owner FROM artifacts a LEFT JOIN versions v ON v.id = a.current_version_id
  WHERE a.created_by = ? AND a.deleted_at IS NULL AND a.current_version_id IS NOT NULL`;
// Shared with the person through a grant linked to their account. "editor" sorts before "viewer".
// Taken-down artifacts are left out, because only their creator may still see them.
const SHARED = `g.role AS role, o.email AS owner FROM artifacts a
  JOIN (SELECT artifact_id, min(role) AS role FROM grants WHERE user_id = ? GROUP BY artifact_id) g ON g.artifact_id = a.id
  LEFT JOIN versions v ON v.id = a.current_version_id LEFT JOIN users o ON o.id = a.created_by
  WHERE a.created_by != ? AND a.deleted_at IS NULL AND a.current_version_id IS NOT NULL AND a.taken_down_at IS NULL`;
const source = (user: User, shared: boolean): [string, string[]] => (shared ? [SHARED, [user.id, user.id]] : [MINE, [user.id]]);

// Names the last row of the page before. The ID separates rows that changed in the same millisecond.
const CURSOR = /^(\d{1,15})_([a-z0-9]{20})$/;

/** The person's artifacts, or those shared with them, most recently changed first. Null if the cursor isn't one of ours. */
async function listRows(db: D1Database, user: User, show: Show, cursor: string | null) {
  const after = cursor === null ? null : CURSOR.exec(cursor);
  if (cursor !== null && !after) return null;
  const [from, binds] = source(user, show === "shared");
  const visibility = show && show !== "shared" ? show : null;
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS}, ${from} ${visibility ? "AND a.visibility = ?" : ""}
       ${after ? "AND (COALESCE(v.created_at, a.created_at), a.id) < (?, ?)" : ""}
       ORDER BY updatedAt DESC, a.id DESC LIMIT ?`,
    )
    .bind(...binds, ...(visibility ? [visibility] : []), ...(after ? [Number(after[1]), after[2]] : []), PAGE_SIZE + 1)
    .all<Row>();
  const rows = results.slice(0, PAGE_SIZE);
  const last = rows.at(-1);
  return { rows, next: last && results.length > PAGE_SIZE ? `${last.updatedAt}_${last.id}` : null };
}

/** One of the person's artifacts, or one shared with them. */
async function findRow(db: D1Database, user: User, id: string): Promise<Row | null> {
  for (const shared of [false, true]) {
    const [from, binds] = source(user, shared);
    const found = await db.prepare(`SELECT ${COLUMNS}, ${from} AND a.id = ?`).bind(...binds, id).first<Row>();
    if (found) return found;
  }
  return null;
}

/** Counts of the person's own artifacts, by who can open them. */
async function countMine(db: D1Database, user: User): Promise<Omit<Counts, "shared">> {
  const { results } = await db
    .prepare(`SELECT a.visibility, count(*) AS n, ${MINE} GROUP BY a.visibility`)
    .bind(user.id)
    .all<{ visibility: Visibility; n: number }>();
  const counts = { all: 0, private: 0, unlisted: 0, public: 0 };
  for (const { visibility, n } of results) {
    counts[visibility] = n;
    counts.all += n;
  }
  return counts;
}

/** Adds the shared count, which scans grants: it has no index by user. */
async function countRows(db: D1Database, user: User): Promise<Counts> {
  const [mine, shared] = await Promise.all([
    countMine(db, user),
    db.prepare(`SELECT count(*) AS n, ${SHARED}`).bind(user.id, user.id).first<number>("n"),
  ]);
  return { ...mine, shared: shared ?? 0 };
}

const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const DAY_AND_YEAR = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const when = (time: number) => (new Date(time).getUTCFullYear() === new Date().getUTCFullYear() ? DAY : DAY_AND_YEAR).format(time);

const copyButton = (id: string, title: string, size = 14) =>
  `<button type="button" class="icon copy" value="${escapeHtml(shareUrl(id))}" aria-label="Copy the link to ${title}" title="Copy link">${icon("copy", size)}</button>`;
const deleteButton = (id: string, title: string, size = 14) =>
  `<button type="button" class="icon delete" value="${escapeHtml(id)}" data-title="${title}" aria-label="Delete ${title}" title="Delete">${icon("delete", size)}</button>`;

function row(r: Row, selected: boolean): string {
  const id = escapeHtml(r.id);
  const title = escapeHtml(r.title);
  const status = r.role
    ? `<span class="vis">${icon(r.role, 14)}${ROLES[r.role]}</span>`
    : r.takenDown
      ? `<span class="vis down">Taken down</span>`
      : `<span class="vis">${icon(r.visibility, 14)}${VISIBILITY_SHORT[r.visibility]}</span>`;
  const acts = copyButton(r.id, title) + (r.role ? "" : deleteButton(r.id, title));
  return `<div class="row" role="option" aria-selected="${selected}" data-id="${id}" data-visibility="${r.visibility}">${icon(FORMAT_ICONS[r.format])}<a class="title" href="/a/${id}">${title}</a>${status}<span class="when">${when(r.updatedAt)}</span><span class="acts">${acts}</span></div>`;
}

function rowsHtml(rows: Row[], selectedId: string | null): string {
  const weekAgo = Date.now() - WEEK;
  const groups: [string, Row[]][] = [
    ["This week", rows.filter((r) => r.updatedAt > weekAgo)],
    ["Earlier", rows.filter((r) => r.updatedAt <= weekAgo)],
  ];
  return groups
    .filter(([, items]) => items.length > 0)
    .map(([name, items]) => `<div class="group">${name}<span>${items.length}</span></div>\n${items.map((r) => row(r, r.id === selectedId)).join("\n")}`)
    .join("\n");
}

/**
 * The artifact itself, scaled to a quarter, from the content Worker like on its own page. It can't be
 * clicked or focused; the link over it opens the artifact.
 */
async function preview(env: Env, request: Request, r: Row): Promise<string> {
  if (r.takenDown) return "";
  let src: string;
  try {
    const key = await importTokenPrivateKey(env.TOKEN_PRIVATE_KEY);
    src = `https://${r.contentId}.${env.CONTENT_DOMAIN}/t/${await signToken(key, r.contentId, r.versionId)}/${ENTRY_PATH}`;
  } catch (err) {
    // The rest of the panel still works. Local development has no key.
    console.error("dashboard preview failed", err);
    return "";
  }
  const mode = chosenMode(request);
  const title = escapeHtml(r.title);
  return `<div class="preview"><iframe src="${escapeHtml(src)}" sandbox="${IFRAME_SANDBOX}" referrerpolicy="no-referrer" loading="lazy" tabindex="-1" aria-hidden="true" title="${title}"${mode ? ` name="theme-${mode}"` : ""}></iframe><a href="/a/${escapeHtml(r.id)}" tabindex="-1" aria-label="Open ${title}"></a></div>`;
}

function inspector(r: Row, sharedWith: number, previewHtml: string): string {
  const id = escapeHtml(r.id);
  const title = escapeHtml(r.title);
  const people = sharedWith === 0 ? "Nobody yet" : sharedWith === 1 ? "1 person" : `${sharedWith} people`;
  const open = `<a class="s-btn" href="/a/${id}">${icon("open", 14)}Open</a>`;
  const link = `<div class="link"><code>${escapeHtml(shareUrl(r.id).replace(/^https:\/\//, ""))}</code>${copyButton(r.id, title)}</div>`;
  if (r.role) {
    const shared: [string, string][] = [
      ["Format", `${icon(FORMAT_ICONS[r.format], 14)}${FORMATS[r.format]}`],
      ["Owner", r.owner ? escapeHtml(r.owner) : "Someone"],
      ["Your role", `${icon(r.role, 14)}${ROLES[r.role]}`],
      ["Version", r.number === null ? "" : `v${r.number}`],
      ["Updated", when(r.updatedAt)],
    ];
    return `${previewHtml}<h2>${title}</h2>
<dl>${shared.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
${link}
<div class="actions">${open}</div>`;
  }
  const details: [string, string][] = [
    ["Format", `${icon(FORMAT_ICONS[r.format], 14)}${FORMATS[r.format]}`],
    ["Access", `${icon(r.visibility, 14)}${VISIBILITY[r.visibility]}`],
    ["Version", r.number === null ? "" : `v${r.number}`],
    ["Updated", when(r.updatedAt)],
    ["Created", when(r.createdAt)],
    ["Shared with", people],
  ];
  const down = r.takenDown ? `<p class="down">Taken down${r.takedownReason ? `: ${escapeHtml(r.takedownReason)}` : ""}</p>` : "";
  const share = r.takenDown ? "" : `<button type="button" popovertarget="share">${icon("share", 14)}Share</button>`;
  return `${previewHtml}<h2>${title}</h2>${down}
<dl>${details.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
${link}
<div class="actions">${open}${share}${deleteButton(r.id, title, 16)}</div>`;
}

function nav(counts: Counts, show: Show): string {
  const item = (v: Show, label: string, iconName: keyof typeof PATHS) => {
    const href = v ? `/dashboard?show=${v}` : "/dashboard";
    return `<a href="${href}"${v === show ? ` aria-current="page"` : ""} data-count="${v ?? "all"}">${icon(iconName)}${label}<span>${counts[v ?? "all"]}</span></a>`;
  };
  return `<nav aria-label="Filter">${item(null, "All", "all")}${VISIBILITIES.map((v) => item(v, VISIBILITY[v], v)).join("")}<hr>${item("shared", "Shared with me", "shared")}</nav>`;
}

/** `note` is text for the toast. */
const answer = (status: number, body: Record<string, unknown>) =>
  json(body, { status, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } });
const GONE = "It's gone. Reload the page to check.";

/** Handles /dashboard and /dashboard/<id>. The caller has checked the Origin of a POST. */
export async function handleDashboardRoute(request: Request, url: URL, env: Env): Promise<Response> {
  const isPage = url.pathname === "/dashboard" && request.method !== "POST";
  try {
    if (request.method === "POST" && url.pathname === "/dashboard") return await remove(request, env);
    if (request.method !== "GET" && request.method !== "HEAD") {
      const res = message(env, 405, "Method not allowed", "This page can only be viewed.");
      res.headers.set("allow", "GET, HEAD, POST");
      return res;
    }
    if (url.pathname !== "/dashboard") return await details(request, url, env);
    return await dashboardPage(request, url, env);
  } catch (err) {
    console.error("dashboard failed", err);
    return isPage
      ? message(env, 503, "Something went wrong", "Try again in a moment.")
      : answer(503, { note: "Something went wrong. Reload the page to check, then try again." });
  }
}

async function dashboardPage(request: Request, url: URL, env: Env): Promise<Response> {
  const session = await findSession(env.DB, request);
  if (!session) {
    return new Response(null, { status: 302, headers: { location: loginPath(url.pathname)!, "cache-control": "no-store" } });
  }
  const { user } = session;
  const wanted = url.searchParams.get("show");
  const show: Show = wanted === "shared" ? "shared" : (VISIBILITIES.find((v) => v === wanted) ?? null);
  const [found, counts] = await Promise.all([listRows(env.DB, user, show, url.searchParams.get("after")), countRows(env.DB, user)]);
  if (!found) return message(env, 400, "Page not found", "The link may be incomplete.", `<p><a href="/dashboard">Back to your artifacts</a></p>`);

  const { rows, next } = found;
  const wantedId = url.searchParams.get("id");
  const selected = rows.find((r) => r.id === wantedId) ?? rows[0] ?? null;
  const mine = selected && !selected.role;
  const emails = mine ? (await listGrants(env.DB, selected.id)).map((grant) => grant.email) : [];
  const heading = show === "shared" ? "Shared with me" : show ? VISIBILITY[show] : "All artifacts";
  const emptyText =
    show === "shared" ? "Nothing shared with you yet." : show ? "Nothing here." : "Nothing here yet. Ask your agent to make something with Postcard.";
  const more = next ? `<a class="more" href="/dashboard?${new URLSearchParams({ ...(show && { show }), after: next })}">Older</a>` : "";
  const script = toggleJs + shareJs + dashboardJs;

  return page(
    env,
    200,
    "Your artifacts",
    `<div class="app">
<aside class="side">${logoLink("/").replace("</a>", "Postcard</a>")}${nav(counts, show)}
<div class="me"><span>${escapeHtml(session.email)}</span><form method="post" action="/auth/logout"><button class="icon" aria-label="Sign out" title="Sign out">${icon("logout")}</button></form>${MODE_BUTTON}</div></aside>
<main class="list"><div class="bar"><h1>${heading}</h1><label class="search">${icon("search", 14)}<input type="search" placeholder="Search" aria-label="Search" autocomplete="off"><kbd>/</kbd></label></div>
<div class="rows" role="listbox" aria-label="${heading}">${rowsHtml(rows, selected?.id ?? null)}</div>
<p class="empty"${rows.length === 0 ? "" : " hidden"}>${emptyText}</p><p class="none" hidden>No matches.</p>${more}</main>
<aside class="inspector" aria-label="Details"${selected ? "" : " hidden"}>${selected ? inspector(selected, emails.length, await preview(env, request, selected)) : ""}</aside>
</div>
<div id="share" popover tabindex="-1" role="dialog" aria-label="Share">${mine && !selected.takenDown ? panel(selected.id, selected.visibility, emails) : ""}</div>
<dialog id="confirm" aria-label="Delete"><form method="dialog"><p></p><div class="end"><button value="cancel" autofocus>Cancel</button><button class="s-btn" value="delete">Delete</button></div></form></dialog>
<div id="toast" popover="manual" role="status"></div>
<script>${script}</script>`,
    { mode: chosenMode(request), css: CSS, scriptHash: await hashScript(script), connect: true },
  );
}

/** GET /dashboard/<id>: the panel, Share popover and row for one artifact as HTML, and the sidebar counts. */
async function details(request: Request, url: URL, env: Env): Promise<Response> {
  const session = await findSession(env.DB, request);
  if (!session) return answer(403, { note: "You're signed out. Reload the page to sign in." });
  const id = url.pathname.slice("/dashboard/".length);
  const r = await findRow(env.DB, session.user, id);
  if (!r) return answer(404, { note: GONE });
  const emails = r.role ? [] : (await listGrants(env.DB, r.id)).map((grant) => grant.email);
  const selected = url.searchParams.get("selected") !== "0";
  return answer(200, {
    inspector: inspector(r, emails.length, url.searchParams.get("preview") === "0" ? "" : await preview(env, request, r)),
    share: r.takenDown || r.role ? "" : panel(r.id, r.visibility, emails),
    row: row(r, selected),
    // Sharing one's own artifact can change its visibility; nothing here changes the shared count.
    counts: r.role ? {} : await countMine(env.DB, session.user),
  });
}

/** POST /dashboard with `delete=<id>`, sent by theme/dashboard.js. */
async function remove(request: Request, env: Env): Promise<Response> {
  const session = await findSession(env.DB, request);
  if (!session) return answer(403, { note: "You're signed out. Reload the page to sign in." });

  const length = request.headers.get("content-length");
  if (length === null || Number(length) > MAX_BODY_BYTES) return answer(413, { note: "That is too long." });
  const id = new URLSearchParams(await request.text()).get("delete");
  if (id === null) return answer(400, { note: "Choose an artifact to delete." });

  const result = await deleteArtifact(env, session.user, id);
  if (!result.ok) return answer(404, { note: GONE });
  return answer(200, { note: `Deleted ${result.title}` });
}
