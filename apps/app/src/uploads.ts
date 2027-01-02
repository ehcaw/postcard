/**
 * Files that can't be sent as text in an MCP call (DESIGN.md, "Uploads"):
 *
 * 1. request_upload stores a row for each file, and returns its link.
 * 2. The agent sends each file to its link with PUT, which stores it in R2 with its hash.
 * 3. publish() finds the row, and copies the file into the artifact.
 *
 * An R2 lifecycle rule deletes the files after a day (docs/cloudflare-setup.md). Until then,
 * an upload can be published more than once. The rows stay.
 */
import {
  ID_PATTERN,
  json,
  MAX_FILE_BYTES,
  MAX_UPLOAD_BYTES_PER_DAY,
  MAX_UPLOAD_BYTES_PER_DAY_OVERALL,
  MAX_UPLOADS_PER_CALL,
  randomId,
  uploadKey,
} from "@postcard/shared";
import { mustBeText } from "./content-type";
import { DAY_MS, startOfDay } from "./day";
import { sha256HexStream, toHex } from "./hash";
import { appOrigin } from "./origin";
import type { Issue } from "./publish";
import type { User } from "./users";

const LINK_MS = 15 * 60 * 1000;

export const uploadUrl = (env: Env, id: string) => `${appOrigin(env)}/upload/${id}`;

// --- request_upload ---

export type RequestedUpload = { filename: string; id: string; expiresAt: number };
export type RequestResult =
  | { ok: true; uploads: RequestedUpload[] }
  | { ok: false; error: "cannot-create" }
  | { ok: false; error: "invalid"; issues: Issue[] }
  | { ok: false; error: "daily-limit"; scope: "account" | "everyone"; bytesLeft: number; resetsAt: number };

export async function requestUploads(
  db: D1Database,
  user: User,
  files: { filename: string; size: number }[],
): Promise<RequestResult> {
  // An editor needs no invite to edit someone else's artifact, so they can upload for it too. publish()
  // checks that they may edit the artifact the upload goes into, and the bytes count against their own limits.
  if (!user.canCreate && !(await isEditorSomewhere(db, user))) return { ok: false, error: "cannot-create" };
  const issues = checkRequest(files);
  if (issues.length > 0) return { ok: false, error: "invalid", issues };

  const now = Date.now();
  const today = startOfDay();
  const expiresAt = now + LINK_MS;
  const uploads = files.map(({ filename }) => ({ filename, id: randomId(), expiresAt }));
  const total = files.reduce((sum, file) => sum + file.size, 0);
  // Counts the sizes asked for, so files that are never sent count too. One statement, so
  // requests at the same moment can't go over the limit together.
  const everyone = "(SELECT COALESCE(SUM(size), 0) FROM uploads WHERE created_at >= ?1)";
  const mine = "(SELECT COALESCE(SUM(size), 0) FROM uploads WHERE created_at >= ?1 AND user_id = ?2)";
  const inserted = await db
    .prepare(
      `INSERT INTO uploads (id, user_id, size, created_at, expires_at)
       SELECT value ->> 'id', ?2, value ->> 'size', ?3, ?4 FROM json_each(?5)
       WHERE ${mine} + ?6 <= ?7 AND ${everyone} + ?6 <= ?8`,
    )
    .bind(
      today, user.id, now, expiresAt,
      JSON.stringify(uploads.map(({ id }, i) => ({ id, size: files[i]!.size }))),
      total, MAX_UPLOAD_BYTES_PER_DAY, MAX_UPLOAD_BYTES_PER_DAY_OVERALL,
    )
    .run();
  if (inserted.meta.changes > 0) return { ok: true, uploads };

  const used = await db
    .prepare(`SELECT ${mine} AS mine, ${everyone} AS everyone`)
    .bind(today, user.id)
    .first<{ mine: number; everyone: number }>();
  const left = MAX_UPLOAD_BYTES_PER_DAY - used!.mine;
  const leftOverall = MAX_UPLOAD_BYTES_PER_DAY_OVERALL - used!.everyone;
  return {
    ok: false,
    error: "daily-limit",
    scope: left <= leftOverall ? "account" : "everyone",
    bytesLeft: Math.max(0, Math.min(left, leftOverall)),
    resetsAt: today + DAY_MS,
  };
}

const isEditorSomewhere = async (db: D1Database, user: User) =>
  (await db.prepare("SELECT 1 FROM grants WHERE user_id = ? AND role = 'editor' LIMIT 1").bind(user.id).first()) !== null;

function checkRequest(files: { filename: string; size: number }[]): Issue[] {
  if (files.length === 0) return [{ message: "there are no files" }];
  if (files.length > MAX_UPLOADS_PER_CALL) {
    return [{ message: `${files.length} files in one call. The limit is ${MAX_UPLOADS_PER_CALL}` }];
  }
  const issues: Issue[] = [];
  for (const { filename, size } of files) {
    const textOnly = mustBeText(filename); // Said now, instead of after the file was sent.
    if (textOnly) issues.push({ path: filename, message: textOnly });
    if (!Number.isInteger(size) || size < 1) {
      issues.push({ path: filename, message: "size must be the file's size in bytes, at least 1" });
    } else if (size > MAX_FILE_BYTES) {
      issues.push({ path: filename, message: `file is larger than ${MAX_FILE_BYTES} bytes` });
    }
  }
  return issues;
}

// --- PUT /upload/<id> ---

const refuse = (status: number, error: string, headers?: HeadersInit) =>
  json({ error }, { status, headers: { "cache-control": "no-store", ...headers } });
const alreadyUsed = () => refuse(409, "this link was already used. Use its upload_id, or request another upload");

/** Takes no cookies or tokens: whoever has the link may send the file, once. */
export async function handleUpload(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method !== "PUT") return refuse(405, "send the file with PUT", { allow: "PUT" });
  const id = url.pathname.slice("/upload/".length);
  const row = ID_PATTERN.test(id)
    ? await env.DB.prepare("SELECT size, hash, expires_at AS expiresAt FROM uploads WHERE id = ?")
        .bind(id)
        .first<{ size: number; hash: string | null; expiresAt: number }>()
    : null;
  if (!row) return refuse(404, "no such upload link");
  if (row.hash !== null) return alreadyUsed();
  if (row.expiresAt <= Date.now()) return refuse(410, "this link has expired. Request another upload");

  // Checked before the body is read, so a file that is too large is never held in memory.
  const length = request.headers.get("content-length");
  if (length === null) return refuse(411, "the request needs a Content-Length");
  const wrongSize = (size: string | number) =>
    refuse(400, `the file has ${size} bytes, but the upload was requested for ${row.size}. Request another upload if the file changed`);
  if (Number(length) !== row.size) return wrongSize(length);
  const body = request.body;
  if (!body) return wrongSize(0);

  // Stream the file through the hasher and into R2, so it never sits whole in memory. A fixed-length
  // stream gives R2 the body's size up front and rejects a body that doesn't match Content-Length.
  const key = uploadKey(id);
  const digest = new crypto.DigestStream("SHA-256");
  const digestWriter = digest.getWriter();
  // Avoid an unhandled rejection if we abort the digest after a length error.
  const digestPromise = digest.digest;
  digestPromise.catch(() => {});
  const fixed = new FixedLengthStream(row.size);
  const fixedWriter = fixed.writable.getWriter();
  // Only the first file is kept, so the hash in D1 always describes the file in R2.
  const storedPromise = env.FILES.put(key, fixed.readable, { onlyIf: new Headers({ "if-none-match": "*" }) });
  const reader = body.getReader();
  let received = 0;
  let tooBig = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > row.size) {
        tooBig = true;
        break;
      }
      await digestWriter.write(value);
      await fixedWriter.write(value);
    }
    if (tooBig || received !== row.size) {
      await reader.cancel().catch(() => {});
      await digestWriter.abort().catch(() => {});
      await fixedWriter.abort().catch(() => {});
      await storedPromise.catch(() => null);
      return wrongSize(received);
    }
    await digestWriter.close();
    await fixedWriter.close();
  } catch (err) {
    await reader.cancel().catch(() => {});
    await digestWriter.abort().catch(() => {});
    await fixedWriter.abort().catch(() => {});
    await storedPromise.catch(() => null);
    throw err;
  }
  const stored = await storedPromise;
  const hash = toHex(await digestPromise);
  if (!stored) {
    // Sent before, but D1 has no hash: that request may have failed halfway. The same file can finish it.
    const existing = await env.FILES.head(key);
    let existingHash = existing?.checksums.toJSON().sha256 ?? null;
    // R2 only records a SHA-256 checksum when the put provided one. For files put without it,
    // hash the stored bytes instead; this only runs after an interrupted upload.
    if (existing && existingHash === null) {
      const object = await env.FILES.get(key);
      if (object) existingHash = await sha256HexStream(object.body);
    }
    if (existingHash !== hash) return alreadyUsed();
  }
  await env.DB.prepare("UPDATE uploads SET hash = ? WHERE id = ?").bind(hash, id).run();
  return json({ upload_id: id, size: row.size }, { status: 201, headers: { "cache-control": "no-store" } });
}

// --- Publishing ---

/** A file that was sent, and can be copied into an artifact. */
export type Upload = { id: string; size: number; hash: string };

/** The user's own uploads with these IDs. `hash` is null if the file wasn't sent. */
export async function findUploads(
  db: D1Database,
  user: User,
  ids: string[],
): Promise<Map<string, { size: number; hash: string | null }>> {
  if (ids.length === 0) return new Map();
  const { results } = await db
    .prepare("SELECT id, size, hash FROM uploads WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))")
    .bind(user.id, JSON.stringify(ids))
    .all<{ id: string; size: number; hash: string | null }>();
  return new Map(results.map(({ id, size, hash }) => [id, { size, hash }]));
}
