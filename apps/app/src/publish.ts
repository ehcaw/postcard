/**
 * Publishing, as in DESIGN.md ("Publishing"):
 *
 * 1. Validate paths, sizes, and content types, then check the daily limit.
 *    An edit first applies its text replacements to the base version's files.
 * 2. Write new blobs to R2, then the manifest.
 * 3. In one D1 batch, insert the version and move `current_version_id`, both
 *    only if it still names the base version.
 * 4. If no row changed, return a conflict that names the live version.
 *
 * Expected outcomes (invalid input, unknown artifact, conflict, daily limit) are
 * returned as typed results. R2 or D1 failures throw; the pointer hasn't moved by then.
 */
import {
  DEFAULT_USER_ID,
  DEFAULT_WORKSPACE_ID,
  ENTRY_PATH,
  ID_PATTERN,
  MAX_CHANGED_FILES_PER_EDIT,
  MAX_FILE_BYTES,
  MAX_FILES_PER_CREATE,
  MAX_FILES_PER_VERSION,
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
} from "@shard/shared";
import { readText } from "./library";
import { checkThemePaths, linkPages, THEME_CSS_PATH, THEME_PATHS } from "./theme";

/** Milestone 1 only has HTML. Markdown and others come in milestone 4. */
export const FORMATS = ["html"] as const;
export type Format = (typeof FORMATS)[number];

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

export type TextFile = { path: string; content: string };

export type PublishResult =
  | {
      ok: true;
      artifactId: string;
      contentId: string;
      versionId: string;
      number: number;
      /** The text files this call added or changed, as published. */
      changed: TextFile[];
    }
  | { ok: false; error: "invalid"; issues: Issue[] }
  | { ok: false; error: "not-found" }
  | { ok: false; error: "conflict"; liveVersionId: string | null }
  /** `resetsAt` is in milliseconds since the epoch. */
  | { ok: false; error: "daily-limit"; resetsAt: number };

export type Storage = { DB: D1Database; FILES: R2Bucket };

export function publish(storage: Storage, input: CreateInput | EditInput): Promise<PublishResult> {
  return "artifactId" in input ? edit(storage, input) : create(storage, input);
}

async function create(storage: Storage, input: CreateInput): Promise<PublishResult> {
  const note = input.note?.trim() || null;
  const issues = [...checkTitle(input.title), ...checkFormat(input.format), ...checkNote(note)];
  const tooMany = checkFileCount(input.files.map((file) => file.path), MAX_FILES_PER_CREATE);
  if (tooMany.length > 0) return invalid([...issues, ...tooMany]);
  const prepared = prepareFiles(input.files, [], issues);
  if (issues.length > 0) return invalid(issues);

  const { manifest, blobs } = await hashFiles(prepared, new Map());
  issues.push(...checkVersion(manifest));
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
        ).bind(artifactId, contentId, DEFAULT_WORKSPACE_ID, DEFAULT_USER_ID, input.title.trim(), input.format, versionId, now),
        storage.DB.prepare(
          `INSERT INTO versions (id, artifact_id, number, created_by, created_at, note) VALUES (?, ?, 1, ?, ?, ?)`,
        ).bind(versionId, artifactId, DEFAULT_USER_ID, now, note),
      ]);
    } catch (err) {
      // Another create took the same name between our check and our insert. Our files
      // under that name are unused (no row points at their version), so try another name.
      if (attempt < MAX_CREATE_ATTEMPTS && isContentIdTaken(err)) continue;
      throw err;
    }
    return { ok: true, artifactId, contentId, versionId, number: 1, changed: textFiles(input.files) };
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

async function edit(storage: Storage, input: EditInput): Promise<PublishResult> {
  if (!ID_PATTERN.test(input.artifactId)) return { ok: false, error: "not-found" };
  const { edits = [], files = [], deletePaths = [] } = input;
  const note = input.note?.trim() || null;
  const issues = [...checkNote(note), ...checkChanges(edits, files, deletePaths)];
  if (issues.length > 0) return invalid(issues);

  const artifact = await liveArtifact(storage.DB, input.artifactId);
  if (!artifact) return { ok: false, error: "not-found" };
  // Cheap early check. The D1 batch below checks again, which is what makes it safe.
  if (artifact.current_version_id !== input.baseVersionId) {
    return { ok: false, error: "conflict", liveVersionId: artifact.current_version_id };
  }

  const base = await storage.FILES.get(manifestKey(artifact.content_id, input.baseVersionId));
  if (!base) throw new Error(`manifest missing for live version ${input.baseVersionId}`);
  const merged = new Map(Object.entries((await base.json<Manifest>()).files));
  const changed = [
    ...(await applyReplacements(storage.FILES, artifact.content_id, merged, edits, issues)),
    // The theme's files are kept from the base version, so only new pages need linking.
    ...(merged.has(THEME_CSS_PATH) ? linkPages(files) : files),
  ];
  const prepared = prepareFiles(changed, deletePaths, issues);
  if (issues.length > 0) return invalid(issues);

  for (const path of deletePaths) {
    if (!merged.delete(path)) issues.push({ path, message: "can't delete: no such file in the base version" });
  }
  const { manifest, blobs } = await hashFiles(prepared, merged);
  issues.push(...checkVersion(manifest));
  if (issues.length > 0) return invalid(issues);

  const limited = await checkDailyLimit(storage.DB);
  if (limited) return limited;

  const versionId = randomId();
  await writeFiles(storage.FILES, artifact.content_id, versionId, blobs, manifest);

  const [inserted, moved] = await storage.DB.batch<{ number: number }>([
    storage.DB.prepare(
      `INSERT INTO versions (id, artifact_id, number, created_by, created_at, note)
       SELECT ?1, id, (SELECT COALESCE(MAX(number), 0) + 1 FROM versions WHERE artifact_id = ?2), ?3, ?4, ?6
       FROM artifacts WHERE id = ?2 AND current_version_id = ?5 AND deleted_at IS NULL
       RETURNING number`,
    ).bind(versionId, input.artifactId, DEFAULT_USER_ID, Date.now(), input.baseVersionId, note),
    storage.DB.prepare(
      `UPDATE artifacts SET current_version_id = ?1
       WHERE id = ?2 AND current_version_id = ?3 AND deleted_at IS NULL`,
    ).bind(versionId, input.artifactId, input.baseVersionId),
  ]);

  const number = inserted?.results[0]?.number;
  if (moved?.meta.changes !== 1 || number === undefined) {
    // Someone else published (or deleted) first. Our R2 files stay unused.
    const live = await liveArtifact(storage.DB, input.artifactId);
    if (!live) return { ok: false, error: "not-found" };
    return { ok: false, error: "conflict", liveVersionId: live.current_version_id };
  }
  return {
    ok: true,
    artifactId: input.artifactId,
    contentId: artifact.content_id,
    versionId,
    number,
    changed: textFiles(changed),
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

type PreparedFile = { path: string; bytes: Uint8Array; contentType: string };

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

/** Checks the whole version, after unchanged files from the base are merged in. */
function checkVersion(manifest: Map<string, ManifestEntry>): Issue[] {
  const issues: Issue[] = [];
  if (!manifest.has(ENTRY_PATH)) issues.push({ path: ENTRY_PATH, message: `every version needs ${ENTRY_PATH}` });
  const count = countFiles(manifest.keys());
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
    manifest.set(file.path, { hash, size: file.bytes.byteLength, contentType: file.contentType });
    blobs.set(hash, file.bytes);
  }
  return { manifest, blobs };
}

async function writeFiles(
  bucket: R2Bucket,
  contentId: string,
  versionId: string,
  blobs: Map<string, Uint8Array>,
  manifest: Map<string, ManifestEntry>,
): Promise<void> {
  await Promise.all(
    Array.from(blobs, async ([hash, bytes]) => {
      const key = blobKey(contentId, hash);
      if (await bucket.head(key)) return;
      // R2 checks the hash, so a corrupted upload fails instead of being stored.
      await bucket.put(key, bytes, { sha256: hash });
    }),
  );
  // Object.fromEntries defines own properties, so a path like "__proto__" is safe.
  const body: Manifest = { files: Object.fromEntries(manifest) };
  await bucket.put(manifestKey(contentId, versionId), JSON.stringify(body), {
    httpMetadata: { contentType: "application/json" },
  });
}

type ArtifactRow = { content_id: string; current_version_id: string | null };

function liveArtifact(db: D1Database, id: string): Promise<ArtifactRow | null> {
  return db
    .prepare("SELECT content_id, current_version_id FROM artifacts WHERE id = ? AND deleted_at IS NULL")
    .bind(id)
    .first<ArtifactRow>();
}
