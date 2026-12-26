/**
 * Publishing, as in DESIGN.md ("Publishing"):
 *
 * 1. Validate paths, sizes, and content types, then check the daily limit.
 *    An edit first applies its text replacements to the base version's files.
 *    Sources, such as Markdown files, are then rendered to HTML files next to them.
 * 2. Write new blobs to R2, then the manifest.
 * 3. In one D1 batch, insert the version and move `current_version_id`, both
 *    only if it still names the base version.
 * 4. If no row changed, return a conflict that names the live version.
 *
 * Expected outcomes (not allowed, invalid input, unknown artifact, conflict, daily limit) are
 * returned as typed results. R2 or D1 failures throw; the pointer hasn't moved by then.
 */
import {
  MAX_CHANGED_FILES_PER_EDIT,
  MAX_FILE_BYTES,
  MAX_FILES_PER_CREATE,
  MAX_FILES_PER_VERSION,
  MAX_MARKDOWN_BYTES_PER_CALL,
  MAX_NOTE_LENGTH,
  MAX_REPLACEMENTS_PER_EDIT,
  MAX_TEXT_BYTES_PER_CALL,
  MAX_TITLE_LENGTH,
  MAX_VERSION_BYTES,
  MAX_VERSIONS_PER_DAY,
  blobKey,
  checkPath,
  manifestKey,
  randomId,
  randomName,
  type Manifest,
  type ManifestEntry,
} from "@postcard/shared";
import { loadFiles, readText } from "./library";
import { authorize, type Refusal } from "./permissions";
import { checkSourcePaths, FORMATS, renderFiles, sourceEntry, type Format, type RenderedFile } from "./render";
import { checkThemePaths, linkPages, THEME_CSS_PATH, THEME_PATHS } from "./theme";
import type { User } from "./users";

export type PublishFile = {
  /** Relative path inside the artifact, such as "css/site.css". */
  path: string;
  /** Text (counted against the per-call text limit) or raw bytes. */
  content: string | Uint8Array;
  contentType: string;
};

export type CreateInput = {
  title: string;
  format: string;
  files: PublishFile[];
  /** A short message about this version. Blank means none. */
  note?: string;
};

export type Replacement = {
  path: string;
  /** Must match exactly once in the file, as earlier replacements left it. */
  oldText: string;
  newText: string;
};

export type EditInput = {
  artifactId: string;
  /** The version this edit is based on. It must still be the live version. */
  baseVersionId: string;
  /** Text replacements in files of the base version, applied in order. */
  edits?: Replacement[];
  /** Files to add or replace whole. Every file not named here is kept from the base version. */
  files?: PublishFile[];
  /** Files of the base version to leave out of the new one. */
  deletePaths?: string[];
  /** A short message about this version. Blank means none. */
  note?: string;
};

export type Issue = { path?: string; message: string };

export type TextFile = {
  path: string;
  content: string;
  /** Only for a rendered file: what it was rendered from. */
  source?: string;
};

export type PublishResult =
  | {
      ok: true;
      artifactId: string;
      contentId: string;
      versionId: string;
      number: number;
      /** The text files this call added or changed, as published, and the pages rendered from them. */
      changed: TextFile[];
    }
  | { ok: false; error: "invalid"; issues: Issue[] }
  | { ok: false; error: Refusal }
  | { ok: false; error: "conflict"; liveVersionId: string | null }
  /** Only for a new artifact: the account has no `can_create`. */
  | { ok: false; error: "cannot-create" }
  /** `resetsAt` is in milliseconds since the epoch. */
  | { ok: false; error: "daily-limit"; resetsAt: number };

export type Storage = { DB: D1Database; FILES: R2Bucket };

export function publish(storage: Storage, user: User, input: CreateInput | EditInput): Promise<PublishResult> {
  return "artifactId" in input ? edit(storage, user, input) : create(storage, user, input);
}

async function create(storage: Storage, user: User, input: CreateInput): Promise<PublishResult> {
  if (!user.canCreate) return { ok: false, error: "cannot-create" };
  const note = input.note?.trim() || null;
  const issues = [...checkTitle(input.title), ...checkFormat(input.format), ...checkNote(note)];
  const tooMany = checkFileCount(input.files.map((file) => file.path), MAX_FILES_PER_CREATE);
  if (tooMany.length > 0) return invalid([...issues, ...tooMany]);
  const format = input.format as Format; // checkFormat adds an issue for any other.
  issues.push(...checkSourcePaths(format, input.files.map((file) => file.path)));
  const prepared = prepareFiles(input.files, [], issues);
  if (issues.length > 0) return invalid(issues);
  const rendered = render(format, prepared, issues);
  if (issues.length > 0) return invalid(issues);

  const { manifest, blobs } = await hashFiles(prepared, new Map());
  issues.push(...checkVersion(format, manifest));
  if (issues.length > 0) return invalid(issues);

  const limited = await checkDailyLimit(storage.DB);
  if (limited) return limited;

  const artifactId = randomId();
  const versionId = randomId();
  for (let attempt = 1; ; attempt++) {
    const contentId = await freeContentId(storage.DB);
    await writeFiles(storage.FILES, contentId, versionId, blobs, manifest);

    const now = Date.now();
    try {
      await storage.DB.batch([
        storage.DB.prepare(
          `INSERT INTO artifacts (id, content_id, workspace_id, created_by, title, format, current_version_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(artifactId, contentId, user.workspaceId, user.id, input.title.trim(), input.format, versionId, now),
        storage.DB.prepare(
          `INSERT INTO versions (id, artifact_id, number, created_by, created_at, note) VALUES (?, ?, 1, ?, ?, ?)`,
        ).bind(versionId, artifactId, user.id, now, note),
      ]);
    } catch (err) {
      // Another create took the same name between our check and our insert. Our files
      // under that name are unused (no row points at their version), so try another name.
      if (attempt < MAX_CREATE_ATTEMPTS && isContentIdTaken(err)) continue;
      throw err;
    }
    return { ok: true, artifactId, contentId, versionId, number: 1, changed: [...textFiles(input.files), ...rendered] };
  }
}

// --- Content names ---

/** Short names to try in one query before falling back to names with a number. */
const NAME_CANDIDATES = 5;
/** How many times create retries if a name is taken by a concurrent create. */
const MAX_CREATE_ATTEMPTS = 3;

/**
 * Picks a content name no artifact has ever used, deleted ones included, so a
 * new artifact never inherits an old one's browser storage. `generate` is for tests.
 */
export async function freeContentId(
  db: D1Database,
  generate: (options: { withNumber: boolean }) => string = randomName,
): Promise<string> {
  for (const withNumber of [false, true]) {
    const candidates = Array.from({ length: NAME_CANDIDATES }, () => generate({ withNumber }));
    const { results } = await db
      .prepare(`SELECT content_id FROM artifacts WHERE content_id IN (${candidates.map(() => "?").join(", ")})`)
      .bind(...candidates)
      .all<{ content_id: string }>();
    const taken = new Set(results.map((row) => row.content_id));
    const free = candidates.find((name) => !taken.has(name));
    if (free) return free;
  }
  throw new Error("no free content name found");
}

export function isContentIdTaken(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed: artifacts\.content_id/.test(err.message);
}

async function edit(storage: Storage, user: User, input: EditInput): Promise<PublishResult> {
  const { edits = [], files = [], deletePaths = [] } = input;
  const note = input.note?.trim() || null;
  const issues = [...checkNote(note), ...checkChanges(edits, files, deletePaths)];
  if (issues.length > 0) return invalid(issues);

  const found = await authorize(storage.DB, user, "edit", input.artifactId);
  if (!found.ok) return found;
  const { artifact } = found;
  // Cheap early check. The D1 batch below checks again, which is what makes it safe.
  if (artifact.liveVersionId !== input.baseVersionId) {
    return { ok: false, error: "conflict", liveVersionId: artifact.liveVersionId };
  }

  const merged = await loadFiles(storage.FILES, artifact.contentId, input.baseVersionId);
  issues.push(
    ...checkSourcePaths(artifact.format, [...edits.map((e) => e.path), ...files.map((f) => f.path), ...deletePaths], merged),
  );
  if (issues.length > 0) return invalid(issues);
  const storedHashes = new Set(Array.from(merged.values(), (entry) => entry.hash));
  const changed = [
    ...(await applyReplacements(storage.FILES, artifact.contentId, merged, edits, issues)),
    // The theme's files are kept from the base version, so only new pages need linking.
    ...(merged.has(THEME_CSS_PATH) ? linkPages(files) : files),
  ];
  const prepared = prepareFiles(changed, deletePaths, issues);
  if (issues.length > 0) return invalid(issues);
  const rendered = render(artifact.format, prepared, issues);

  for (const path of deletePaths) {
    if (!merged.delete(path)) issues.push({ path, message: "can't delete: no such file in the base version" });
    for (const [output, { source }] of merged) if (source === path) merged.delete(output);
  }
  const { manifest, blobs } = await hashFiles(prepared, merged);
  // The base version's blobs are in R2 already, so files that didn't change aren't sent again.
  for (const hash of storedHashes) blobs.delete(hash);
  issues.push(...checkVersion(artifact.format, manifest));
  if (issues.length > 0) return invalid(issues);

  const limited = await checkDailyLimit(storage.DB);
  if (limited) return limited;

  const versionId = randomId();
  await writeFiles(storage.FILES, artifact.contentId, versionId, blobs, manifest);

  const [inserted, moved] = await storage.DB.batch<{ number: number }>([
    storage.DB.prepare(
      `INSERT INTO versions (id, artifact_id, number, created_by, created_at, note)
       SELECT ?1, id, (SELECT COALESCE(MAX(number), 0) + 1 FROM versions WHERE artifact_id = ?2), ?3, ?4, ?6
       FROM artifacts WHERE id = ?2 AND current_version_id = ?5 AND deleted_at IS NULL
       RETURNING number`,
    ).bind(versionId, input.artifactId, user.id, Date.now(), input.baseVersionId, note),
    storage.DB.prepare(
      `UPDATE artifacts SET current_version_id = ?1
       WHERE id = ?2 AND current_version_id = ?3 AND deleted_at IS NULL`,
    ).bind(versionId, input.artifactId, input.baseVersionId),
  ]);

  const number = inserted?.results[0]?.number;
  if (moved?.meta.changes !== 1 || number === undefined) {
    // Someone else published (or deleted) first. Our R2 files stay unused.
    const now = await authorize(storage.DB, user, "edit", input.artifactId);
    if (!now.ok) return now;
    return { ok: false, error: "conflict", liveVersionId: now.artifact.liveVersionId };
  }
  return {
    ok: true,
    artifactId: input.artifactId,
    contentId: artifact.contentId,
    versionId,
    number,
    changed: [...textFiles(changed), ...rendered],
  };
}

/** Checks an edit call as far as possible without reading the base version. */
function checkChanges(edits: Replacement[], files: PublishFile[], deletePaths: string[]): Issue[] {
  if (edits.length + files.length + deletePaths.length === 0) return [{ message: "there is nothing to change" }];
  if (edits.length > MAX_REPLACEMENTS_PER_EDIT) {
    return [{ message: `${edits.length} text replacements in one call. The limit is ${MAX_REPLACEMENTS_PER_EDIT}` }];
  }
  const edited = new Set(edits.map((edit) => edit.path));
  const written = files.map((file) => file.path);
  const issues = checkFileCount([...edited, ...written], MAX_CHANGED_FILES_PER_EDIT);
  if (issues.length > 0) return issues;

  const touched = new Set([...edited, ...written, ...deletePaths]);
  issues.push(...checkThemePaths(Array.from(touched, (path) => ({ path }))));
  for (const path of new Set(written)) {
    if (edited.has(path)) issues.push({ path, message: "path is in both edits and files. Use one of them" });
  }
  for (const path of new Set(deletePaths)) {
    if (edited.has(path)) issues.push({ path, message: "path is both edited and deleted" });
  }
  return issues;
}

/**
 * Applies the replacements to the base version's files, and returns the new files. Adds an issue
 * for each one that fails, so the caller must publish nothing if there are any.
 */
async function applyReplacements(
  bucket: R2Bucket,
  contentId: string,
  base: ReadonlyMap<string, ManifestEntry>,
  edits: Replacement[],
  issues: Issue[],
): Promise<PublishFile[]> {
  const byPath = new Map<string, (Replacement & { label: string })[]>();
  for (const [i, edit] of edits.entries()) {
    const group = byPath.get(edit.path) ?? [];
    group.push({ ...edit, label: `edit ${i + 1}` });
    byPath.set(edit.path, group);
  }

  const files: PublishFile[] = [];
  let length = 0;
  for (const [path, group] of byPath) {
    const { label } = group[0]!;
    const entry = base.get(path);
    if (!entry) {
      issues.push({ path, message: `${label}: no such file in the base version. To add a file, use files` });
      continue;
    }
    let content = await readText(bucket, contentId, entry);
    if (content === null) {
      issues.push({ path, message: `${label}: the file isn't text (${entry.contentType}), so it can't be edited` });
      continue;
    }
    for (const { oldText, newText, label } of group) {
      const at = content.indexOf(oldText);
      const problem =
        oldText === ""
          ? "old_text is empty"
          : oldText === newText
            ? "old_text and new_text are the same"
            : at === -1
              ? "old_text wasn't found. It must match the file exactly, including spaces and line breaks"
              : content.indexOf(oldText, at + 1) !== -1
                ? "old_text matches more than once. Include more of the text around it"
                : null;
      if (problem) issues.push({ path, message: `${label}: ${problem}` });
      // Not String.replace, which gives "$&" and the like in the new text a special meaning.
      else content = content.slice(0, at) + newText + content.slice(at + oldText.length);
    }
    files.push({ path, content, contentType: entry.contentType });
    // Already over the text limit, which prepareFiles reports. Don't spend CPU on the rest.
    length += content.length;
    if (length > MAX_TEXT_BYTES_PER_CALL) break;
  }
  return files;
}

// --- Daily limit ---

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Counts today's versions, deleted artifacts included. Returns null if there is room for one more.
 *
 * Runs before anything is written to R2. Publishes at the same moment can each see the last free
 * place and go slightly over, which is fine: the limit is far below what the free tier allows.
 */
async function checkDailyLimit(db: D1Database): Promise<PublishResult | null> {
  // Epoch days start at midnight UTC.
  const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM versions WHERE created_at >= ?")
    .bind(today)
    .first<{ n: number }>();
  return row!.n < MAX_VERSIONS_PER_DAY ? null : { ok: false, error: "daily-limit", resetsAt: today + DAY_MS };
}

// --- Validation ---

type PreparedFile = { path: string; bytes: Uint8Array; contentType: string; source?: string };

const encoder = new TextEncoder();
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// type/subtype with optional parameters, printable ASCII only.
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(;[ -~]*)?$/i;

function invalid(issues: Issue[]): PublishResult {
  return { ok: false, error: "invalid", issues };
}

function checkTitle(title: string): Issue[] {
  const trimmed = title.trim();
  if (trimmed.length === 0) return [{ message: "title is empty" }];
  if (trimmed.length > MAX_TITLE_LENGTH) return [{ message: `title is longer than ${MAX_TITLE_LENGTH} characters` }];
  if (CONTROL_CHARS.test(trimmed)) return [{ message: "title has a control character" }];
  return [];
}

function checkNote(note: string | null): Issue[] {
  if (note === null) return [];
  if (note.length > MAX_NOTE_LENGTH) return [{ message: `note is longer than ${MAX_NOTE_LENGTH} characters` }];
  if (CONTROL_CHARS.test(note)) return [{ message: "note has a line break or another control character" }];
  return [];
}

function checkFormat(format: string): Issue[] {
  return (FORMATS as readonly string[]).includes(format)
    ? []
    : [{ message: `format must be one of: ${FORMATS.join(", ")}` }];
}

/** How many of these paths count toward the file limits. */
function countFiles(paths: Iterable<string>): number {
  let count = 0;
  for (const path of paths) if (!THEME_PATHS.has(path)) count++;
  return count;
}

function checkFileCount(paths: string[], max: number): Issue[] {
  const count = countFiles(paths);
  return count > max ? [{ message: `${count} files in one call. The limit is ${max}` }] : [];
}

function textFiles(files: PublishFile[]): TextFile[] {
  return files.flatMap(({ path, content }) => (typeof content === "string" ? [{ path, content }] : []));
}

/** Checks each file and path to delete, adding to `issues`. Returns the files as bytes. */
function prepareFiles(files: PublishFile[], deletePaths: string[], issues: Issue[]): PreparedFile[] {
  const seen = new Set<string>();
  const prepared: PreparedFile[] = [];
  let textBytes = 0;

  for (const file of files) {
    const { path, contentType } = file;
    const pathProblem = checkPath(path);
    if (pathProblem) {
      issues.push({ path, message: pathProblem });
      continue;
    }
    if (seen.has(path)) issues.push({ path, message: "path is listed twice" });
    seen.add(path);
    if (contentType.length > 200 || !CONTENT_TYPE.test(contentType)) {
      issues.push({ path, message: "content type must look like type/subtype, such as text/html" });
    }
    const bytes = typeof file.content === "string" ? encoder.encode(file.content) : file.content;
    if (typeof file.content === "string") textBytes += bytes.byteLength;
    if (bytes.byteLength > MAX_FILE_BYTES) {
      issues.push({ path, message: `file is larger than ${MAX_FILE_BYTES} bytes` });
    }
    prepared.push({ path, bytes, contentType });
  }

  const deleted = new Set<string>();
  for (const path of deletePaths) {
    const pathProblem = checkPath(path);
    if (pathProblem) issues.push({ path, message: pathProblem });
    else if (seen.has(path)) issues.push({ path, message: "path is both written and deleted" });
    else if (deleted.has(path)) issues.push({ path, message: "path is listed twice" });
    deleted.add(path);
  }

  if (textBytes > MAX_TEXT_BYTES_PER_CALL) {
    issues.push({ message: `more than ${MAX_TEXT_BYTES_PER_CALL} bytes of text in one call` });
  }
  return prepared;
}

/**
 * Renders the sources among the prepared files, and adds the output to them. The output
 * doesn't count toward the text and file limits, but does toward the size of the version.
 */
function render(format: Format, prepared: PreparedFile[], issues: Issue[]): RenderedFile[] {
  if (format === "html") return [];
  let sourceBytes = 0;
  for (const { path, bytes } of prepared) if (path.endsWith(".md")) sourceBytes += bytes.byteLength;
  if (sourceBytes > MAX_MARKDOWN_BYTES_PER_CALL) {
    issues.push({
      message: `${sourceBytes} bytes of Markdown in one call. The limit is ${MAX_MARKDOWN_BYTES_PER_CALL}, so use several smaller files and calls`,
    });
    return [];
  }
  const rendered = renderFiles(format, prepared, issues);
  for (const { path, content, contentType, source } of rendered) {
    const pathProblem = checkPath(path); // It is longer than its source's path.
    if (pathProblem) issues.push({ path: source, message: `its page can't be made: ${pathProblem}` });
    const bytes = encoder.encode(content);
    if (bytes.byteLength > MAX_FILE_BYTES) {
      issues.push({ path: source, message: `its rendered page is larger than ${MAX_FILE_BYTES} bytes` });
    }
    prepared.push({ path, bytes, contentType, source });
  }
  return rendered;
}

/** Checks the whole version, after unchanged files from the base are merged in. */
function checkVersion(format: Format, manifest: Map<string, ManifestEntry>): Issue[] {
  const issues: Issue[] = [];
  const entry = sourceEntry(format);
  if (!manifest.has(entry)) issues.push({ path: entry, message: `every version needs ${entry}` });
  const count = countFiles(Array.from(manifest).flatMap(([path, { source }]) => (source ? [] : [path])));
  if (count > MAX_FILES_PER_VERSION) {
    issues.push({ message: `the version would have ${count} files. The limit is ${MAX_FILES_PER_VERSION}` });
  }
  let total = 0;
  for (const entry of manifest.values()) total += entry.size;
  if (total > MAX_VERSION_BYTES) issues.push({ message: `version is larger than ${MAX_VERSION_BYTES} bytes` });
  return issues;
}

// --- Storage ---

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Adds the files to `manifest` (overwriting same paths). Returns the blobs to write, one per hash. */
async function hashFiles(files: PreparedFile[], manifest: Map<string, ManifestEntry>) {
  const blobs = new Map<string, Uint8Array>();
  for (const file of files) {
    const hash = await sha256Hex(file.bytes);
    manifest.set(file.path, { hash, size: file.bytes.byteLength, contentType: file.contentType, source: file.source });
    blobs.set(hash, file.bytes);
  }
  return { manifest, blobs };
}

/** Writes the blobs, then the manifest. Writing a blob that exists is harmless: its name is its hash. */
async function writeFiles(
  bucket: R2Bucket,
  contentId: string,
  versionId: string,
  blobs: Map<string, Uint8Array>,
  manifest: Map<string, ManifestEntry>,
): Promise<void> {
  await Promise.all(
    // R2 checks the hash, so a corrupted upload fails instead of being stored.
    Array.from(blobs, ([hash, bytes]) => bucket.put(blobKey(contentId, hash), bytes, { sha256: hash })),
  );
  // Object.fromEntries defines own properties, so a path like "__proto__" is safe.
  const body: Manifest = { files: Object.fromEntries(manifest) };
  await bucket.put(manifestKey(contentId, versionId), JSON.stringify(body), {
    httpMetadata: { contentType: "application/json" },
  });
}
