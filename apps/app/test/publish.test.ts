import {
  ADJECTIVES,
  CONTENT_ID_PATTERN,
  NOUNS,
  ID_LENGTH,
  ID_PATTERN,
  MAX_CHANGED_FILES_PER_EDIT,
  MAX_FILE_BYTES,
  MAX_FILES_PER_CREATE,
  MAX_FILES_PER_VERSION,
  MAX_NOTE_LENGTH,
  MAX_REPLACEMENTS_PER_EDIT,
  MAX_TEXT_BYTES_PER_CALL,
  MAX_VERSIONS_PER_DAY,
  blobKey,
  manifestKey,
  randomId,
  randomName,
  type Manifest,
} from "@postcard/shared";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openVersion } from "../src/library";
import { freeContentId, isContentIdTaken, publish, type EditInput, type PublishFile, type PublishResult, type Storage } from "../src/publish";
import { applyTheme, FORMAT_FILES, THEME_PATHS } from "../src/theme";
import { grant, newUser, owner } from "./users";

const storage: Storage = { DB: env.DB, FILES: env.FILES };
const MiB = 1024 * 1024;

const file = (path: string, content: string | Uint8Array, contentType = "text/plain"): PublishFile => ({
  path,
  content,
  contentType,
});
const page = (text: string) => file("index.html", `<h1>${text}</h1>`, "text/html; charset=utf-8");

type Ok = Extract<PublishResult, { ok: true }>;

function expectOk(result: PublishResult): Ok {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result;
}

async function create(files: PublishFile[] = [page("v1")]): Promise<Ok> {
  return expectOk(await publish(storage, owner, { title: "Test", format: "html", files }));
}

async function liveVersion(artifactId: string): Promise<string | null | undefined> {
  const row = await env.DB.prepare("SELECT current_version_id FROM artifacts WHERE id = ?")
    .bind(artifactId)
    .first<{ current_version_id: string | null }>();
  return row?.current_version_id;
}

async function count(table: "artifacts" | "versions"): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return row?.n ?? 0;
}

async function manifestOf(result: Ok): Promise<Manifest> {
  const object = await env.FILES.get(manifestKey(result.contentId, result.versionId));
  if (!object) throw new Error("no manifest");
  return object.json<Manifest>();
}

// Storage isn't reset between tests, so start each one empty.
beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM grants"),
    env.DB.prepare("DELETE FROM versions"),
    env.DB.prepare("DELETE FROM artifacts"),
  ]);
  const keys = (await env.FILES.list()).objects.map((object) => object.key);
  if (keys.length > 0) await env.FILES.delete(keys);
});

describe("randomId", () => {
  it("has at least 100 bits in lowercase letters and digits", () => {
    expect(ID_LENGTH * Math.log2(36)).toBeGreaterThanOrEqual(100);
    const ids = Array.from({ length: 1000 }, randomId);
    for (const id of ids) {
      expect(id).toMatch(ID_PATTERN);
      expect(id).toMatch(CONTENT_ID_PATTERN);
    }
    expect(new Set(ids).size).toBe(ids.length);
    // 20,000 characters: every one of the 36 should show up.
    expect(new Set(ids.join("")).size).toBe(36);
  });
});

describe("content names", () => {
  it("are adjective-noun pairs that are valid subdomain labels", () => {
    for (let i = 0; i < 1000; i++) {
      const name = randomName();
      expect(name).toMatch(/^[a-z]+-[a-z]+$/);
      expect(name).toMatch(CONTENT_ID_PATTERN);
      const numbered = randomName({ withNumber: true });
      expect(numbered).toMatch(/^[a-z]+-[a-z]+-[1-9][0-9]{3}$/);
      expect(numbered).toMatch(CONTENT_ID_PATTERN);
    }
  });

  it("use word lists of lowercase letters with no repeats", () => {
    for (const list of [ADJECTIVES, NOUNS]) {
      expect(new Set(list).size).toBe(list.length);
      for (const word of list) expect(word).toMatch(/^[a-z]{2,12}$/);
    }
    // About 37,000 short names before numbers are needed.
    expect(ADJECTIVES.length * NOUNS.length).toBeGreaterThan(35_000);
  });

  it("still accepts older all-random content IDs, and refuses bad labels", () => {
    expect(randomId()).toMatch(CONTENT_ID_PATTERN);
    for (const bad of ["", "-dolphin", "humble-", "humble--dolphin", "Humble-dolphin", "a.b", "a_b", "a".repeat(64)]) {
      expect(bad, bad).not.toMatch(CONTENT_ID_PATTERN);
    }
  });

  async function insertArtifact(contentId: string, deleted = false) {
    await env.DB.prepare(
      `INSERT INTO artifacts (id, content_id, workspace_id, created_by, title, format, created_at, deleted_at)
       VALUES (?, ?, ?, ?, 'T', 'html', 0, ?)`,
    ).bind(randomId(), contentId, owner.workspaceId, owner.id, deleted ? 1 : null).run();
  }

  it("never reuses a name, even one from a deleted artifact", async () => {
    await insertArtifact("humble-dolphin", true);
    await insertArtifact("brave-otter");
    const names = ["humble-dolphin", "brave-otter", "sunny-koala"];
    let i = 0;
    expect(await freeContentId(env.DB, () => names[i++ % names.length]!)).toBe("sunny-koala");
  });

  it("falls back to a name with a number when every short candidate is taken", async () => {
    await insertArtifact("humble-dolphin");
    const name = await freeContentId(env.DB, ({ withNumber }) => (withNumber ? "humble-dolphin-4821" : "humble-dolphin"));
    expect(name).toBe("humble-dolphin-4821");
  });

  it("recognises a content_id unique conflict from D1", async () => {
    await insertArtifact("humble-dolphin");
    const err = await insertArtifact("humble-dolphin").catch((e: unknown) => e);
    expect(isContentIdTaken(err)).toBe(true);
    expect(isContentIdTaken(new Error("UNIQUE constraint failed: versions.artifact_id"))).toBe(false);
  });
});

describe("create", () => {
  it("writes blobs, the manifest, and rows for version 1", async () => {
    const result = await create([page("hello"), file("css/site.css", "body{}", "text/css")]);
    expect(result.number).toBe(1);
    expect(result.artifactId).toMatch(ID_PATTERN);
    expect(result.contentId).toMatch(/^[a-z]+-[a-z]+$/);
    expect(result.contentId).not.toBe(result.artifactId);

    const artifact = await env.DB.prepare("SELECT * FROM artifacts WHERE id = ?").bind(result.artifactId).first();
    expect(artifact).toMatchObject({
      content_id: result.contentId,
      workspace_id: owner.workspaceId,
      created_by: owner.id,
      title: "Test",
      format: "html",
      visibility: "private",
      current_version_id: result.versionId,
      deleted_at: null,
    });
    const version = await env.DB.prepare("SELECT * FROM versions WHERE id = ?").bind(result.versionId).first();
    expect(version).toMatchObject({ artifact_id: result.artifactId, number: 1, created_by: owner.id });

    const manifest = await manifestOf(result);
    expect(Object.keys(manifest.files).sort()).toEqual(["css/site.css", "index.html"]);
    const entry = manifest.files["index.html"]!;
    expect(entry).toMatchObject({ size: 14, contentType: "text/html; charset=utf-8" });
    expect(entry.hash).toMatch(/^[0-9a-f]{64}$/);
    const blob = await env.FILES.get(blobKey(result.contentId, entry.hash));
    expect(await blob?.text()).toBe("<h1>hello</h1>");
  });

  it("requires index.html", async () => {
    const result = await publish(storage, owner, { title: "T", format: "html", files: [file("about.html", "x")] });
    expect(result).toMatchObject({ ok: false, error: "invalid", issues: [{ path: "index.html" }] });
    expect(await count("artifacts")).toBe(0);
  });

  it("checks the title, format, and content type", async () => {
    const result = await publish(storage, owner, {
      title: "  ",
      format: "pdf",
      files: [file("index.html", "x", "html")],
    });
    expect(result.ok).toBe(false);
    if (result.ok || result.error !== "invalid") return;
    expect(result.issues).toHaveLength(3);
  });

  it("refuses the same path twice", async () => {
    const result = await publish(storage, owner, { title: "T", format: "html", files: [page("a"), page("b")] });
    expect(result).toMatchObject({ ok: false, error: "invalid" });
  });
});

describe("paths", () => {
  const invalid = [
    "../x",
    "a/../b",
    "./a",
    "a/.",
    "/abs",
    "a//b",
    "a/",
    "",
    "a\\b",
    "a\u0000b",
    "a\nb",
    "a\u007fb",
    "a?b",
    "a#b",
    "%2e%2e/x",
    "x".repeat(257),
  ];

  it.each(invalid)("refuses %j and writes nothing", async (path) => {
    const result = await publish(storage, owner, { title: "T", format: "html", files: [page("x"), file(path, "x")] });
    expect(result).toMatchObject({ ok: false, error: "invalid", issues: [{ path }] });
    expect(await count("artifacts")).toBe(0);
    expect((await env.FILES.list()).objects).toHaveLength(0);
  });

  it("accepts nested paths and dots inside names", async () => {
    const result = await create([page("x"), file("a/b.c/.well-known/x..y.txt", "x"), file("x".repeat(256), "y")]);
    expect(Object.keys((await manifestOf(result)).files)).toHaveLength(3);
  });

  it("refuses invalid paths to delete", async () => {
    const v1 = await create();
    const result = await publish(storage, owner, {
      artifactId: v1.artifactId,
      baseVersionId: v1.versionId,
      files: [],
      deletePaths: ["../index.html"],
    });
    expect(result).toMatchObject({ ok: false, error: "invalid", issues: [{ path: "../index.html" }] });
  });
});

describe("limits", () => {
  it("refuses a file over 5 MB", async () => {
    const result = await publish(storage, owner, {
      title: "T",
      format: "html",
      files: [page("x"), file("big.bin", new Uint8Array(MAX_FILE_BYTES + 1), "application/octet-stream")],
    });
    expect(result).toMatchObject({ ok: false, error: "invalid", issues: [{ path: "big.bin" }] });
  });

  it("accepts a file of exactly 5 MB", async () => {
    await create([page("x"), file("big.bin", new Uint8Array(MAX_FILE_BYTES), "application/octet-stream")]);
  });

  it("refuses more than 1 MB of text in one call", async () => {
    const half = "a".repeat(MAX_TEXT_BYTES_PER_CALL / 2);
    const result = await publish(storage, owner, {
      title: "T",
      format: "html",
      files: [page("x"), file("a.txt", half), file("b.txt", half)],
    });
    expect(result).toMatchObject({ ok: false, error: "invalid" });
    if (result.ok || result.error !== "invalid") return;
    expect(result.issues[0]?.message).toContain("text");
  });

  it("counts text as UTF-8 bytes", async () => {
    // 350,000 three-byte characters: under 1 MB in characters, over it in bytes.
    const result = await publish(storage, owner, { title: "T", format: "html", files: [page("€".repeat(350_000))] });
    expect(result).toMatchObject({ ok: false, error: "invalid" });
  });

  it("refuses a version over 25 MB, counting files kept from the base", async () => {
    const chunk = (n: number) => file(`part${n}.bin`, new Uint8Array(4.5 * MiB).fill(n), "application/octet-stream");
    const v1 = await create([page("x"), chunk(1), chunk(2), chunk(3), chunk(4), chunk(5)]);

    const result = await publish(storage, owner, {
      artifactId: v1.artifactId,
      baseVersionId: v1.versionId,
      files: [chunk(6)],
    });
    expect(result).toMatchObject({ ok: false, error: "invalid" });
    expect(await liveVersion(v1.artifactId)).toBe(v1.versionId);
  });
});

/** Everything stored, to show that a refused call wrote nothing. */
async function snapshot() {
  const keys = (await env.FILES.list()).objects.map((object) => object.key);
  const [artifacts, versions] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM artifacts ORDER BY id"),
    env.DB.prepare("SELECT * FROM versions ORDER BY id"),
  ]);
  return { keys, artifacts: artifacts!.results, versions: versions!.results };
}

const manyFiles = (count: number, prefix = "f") => Array.from({ length: count }, (_, i) => file(`${prefix}${i}.txt`, "x"));

describe("file count limits", () => {
  const themed = (count: number) =>
    applyTheme([{ path: "index.html", content: "x", contentType: "text/html" }, ...manyFiles(count - 1).map((f) => ({ ...f, content: "x" }))]);

  it("accepts the most files per create, not counting the theme's", async () => {
    const result = await create(themed(MAX_FILES_PER_CREATE));
    expect(Object.keys((await manifestOf(result)).files)).toHaveLength(MAX_FILES_PER_CREATE + THEME_PATHS.size - Object.values(FORMAT_FILES).flat().length);
  });

  it("refuses one more, names the limit, and writes nothing", async () => {
    const before = await snapshot();
    const result = await publish(storage, owner, { title: "T", format: "html", files: themed(MAX_FILES_PER_CREATE + 1) });
    expect(result).toEqual({
      ok: false,
      error: "invalid",
      issues: [{ message: "51 files in one call. The limit is 50" }],
    });
    expect(await snapshot()).toEqual(before);
  });

  it("limits a version's files, counting ones kept from the base", async () => {
    const v1 = await create(themed(MAX_FILES_PER_CREATE));
    const edit = (base: Ok, files: PublishFile[]) =>
      publish(storage, owner, { artifactId: v1.artifactId, baseVersionId: base.versionId, files });
    const added = manyFiles(MAX_FILES_PER_VERSION - MAX_FILES_PER_CREATE, "g");
    let full = v1;
    for (let i = 0; i < added.length; i += MAX_CHANGED_FILES_PER_EDIT) {
      full = expectOk(await edit(full, added.slice(i, i + MAX_CHANGED_FILES_PER_EDIT)));
    }

    const before = await snapshot();
    expect(await edit(full, [file("one-more.txt", "x")])).toEqual({
      ok: false,
      error: "invalid",
      issues: [{ message: "the version would have 101 files. The limit is 100" }],
    });
    expect(await snapshot()).toEqual(before);
    // Replacing a file adds none.
    expectOk(await edit(full, [file("g0.txt", "changed")]));
  });

  it("still opens an older version with more files, and lets an edit shrink it", async () => {
    const v1 = await create();
    const manifest = await manifestOf(v1);
    const entry = manifest.files["index.html"]!;
    for (let i = 0; i < 150; i++) manifest.files[`old${i}.txt`] = entry;
    await env.FILES.put(manifestKey(v1.contentId, v1.versionId), JSON.stringify(manifest));

    const opened = await openVersion(storage, owner, v1.artifactId);
    expect(opened.ok && opened.version.files.size).toBe(151);
    expectOk(
      await publish(storage, owner, {
        artifactId: v1.artifactId,
        baseVersionId: v1.versionId,
        files: [],
        deletePaths: Array.from({ length: 60 }, (_, i) => `old${i}.txt`),
      }),
    );
  });
});

describe("daily limit", () => {
  const midnight = Date.UTC(2027, 0, 2);
  const at = (time: number) => vi.spyOn(Date, "now").mockReturnValue(time);
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Adds version rows published at `time`. */
  async function addVersions(artifactId: string, count: number, time: number) {
    await env.DB.batch(
      Array.from({ length: count }, (_, i) =>
        env.DB.prepare("INSERT INTO versions (id, artifact_id, number, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
          .bind(randomId(), artifactId, 100 + i, owner.id, time),
      ),
    );
  }

  it("refuses create and edit once it is reached, writes nothing, and resets at midnight UTC", async () => {
    at(midnight - 1000);
    const v1 = await create();
    await addVersions(v1.artifactId, MAX_VERSIONS_PER_DAY - 2, midnight - 24 * 60 * 60 * 1000);
    const edit = { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [page("v2")] };
    // Deleted artifacts still count.
    const last = await create([page("the last one")]);
    await env.DB.prepare("UPDATE artifacts SET deleted_at = 1 WHERE id = ?").bind(last.artifactId).run();

    const before = await snapshot();
    const refused = { ok: false, error: "daily-limit", scope: "account", resetsAt: midnight };
    expect(await publish(storage, owner, { title: "T", format: "html", files: [page("new")] })).toEqual(refused);
    expect(await publish(storage, owner, edit)).toEqual(refused);
    expect(await snapshot()).toEqual(before);
    expect((await openVersion(storage, owner, v1.artifactId)).ok).toBe(true);

    at(midnight);
    expectOk(await publish(storage, owner, edit));
  });

  it("doesn't count earlier days", async () => {
    at(midnight);
    const v1 = await create();
    await addVersions(v1.artifactId, MAX_VERSIONS_PER_DAY, midnight - 1);
    await create();
  });
});

describe("notes", () => {
  const noteOf = async (note?: string) => {
    const { versionId } = expectOk(await publish(storage, owner, { title: "T", format: "html", files: [page("x")], note }));
    return (await env.DB.prepare("SELECT note FROM versions WHERE id = ?").bind(versionId).first<{ note: string | null }>())!.note;
  };

  it("are stored, trimmed, and optional", async () => {
    expect(await noteOf(" First draft ")).toBe("First draft");
    expect(await noteOf("x".repeat(MAX_NOTE_LENGTH))).toHaveLength(MAX_NOTE_LENGTH);
    expect(await noteOf()).toBeNull();
    expect(await noteOf("  ")).toBeNull();
  });

  it.each([
    ["x".repeat(MAX_NOTE_LENGTH + 1), "note is longer than 200 characters"],
    ["a\nb", "note has a line break or another control character"],
  ])("refuses a bad note and writes nothing", async (note, message) => {
    const before = await snapshot();
    const result = await publish(storage, owner, { title: "T", format: "html", files: [page("x")], note });
    expect(result).toEqual({ ok: false, error: "invalid", issues: [{ message }] });
    expect(await snapshot()).toEqual(before);
  });
});

describe("edit", () => {
  it("merges changed files onto the base manifest", async () => {
    const v1 = await create([page("v1"), file("a.css", "a1", "text/css"), file("b.js", "b", "text/javascript")]);
    const before = await manifestOf(v1);

    const v2 = expectOk(
      await publish(storage, owner, {
        artifactId: v1.artifactId,
        baseVersionId: v1.versionId,
        files: [file("a.css", "a2", "text/css"), file("c.txt", "c")],
        deletePaths: ["b.js"],
      }),
    );
    expect(v2.contentId).toBe(v1.contentId);
    expect(v2.number).toBe(2);
    expect(await liveVersion(v1.artifactId)).toBe(v2.versionId);

    const after = await manifestOf(v2);
    expect(Object.keys(after.files).sort()).toEqual(["a.css", "c.txt", "index.html"]);
    expect(after.files["index.html"]).toEqual(before.files["index.html"]);
    expect(after.files["a.css"]?.hash).not.toBe(before.files["a.css"]?.hash);
    // The old version's manifest is untouched.
    expect(await manifestOf(v1)).toEqual(before);
  });

  it("refuses to delete a missing file or index.html", async () => {
    const v1 = await create();
    for (const deletePaths of [["nope.txt"], ["index.html"]]) {
      const result = await publish(storage, owner, {
        artifactId: v1.artifactId,
        baseVersionId: v1.versionId,
        files: [],
        deletePaths,
      });
      expect(result).toMatchObject({ ok: false, error: "invalid" });
    }
    expect(await liveVersion(v1.artifactId)).toBe(v1.versionId);
  });

  it("returns no-artifact for an unknown artifact", async () => {
    const result = await publish(storage, owner, { artifactId: randomId(), baseVersionId: randomId(), files: [page("x")] });
    expect(result).toEqual({ ok: false, error: "no-artifact" });
  });

  it("numbers versions one more than the highest, even after a rollback", async () => {
    const v1 = await create();
    let base = v1.versionId;
    for (const expected of [2, 3]) {
      const next = expectOk(
        await publish(storage, owner, { artifactId: v1.artifactId, baseVersionId: base, files: [page(`v${expected}`)] }),
      );
      expect(next.number).toBe(expected);
      base = next.versionId;
    }
    // A rollback (milestone 2) moves the pointer back without deleting versions.
    await env.DB.prepare("UPDATE artifacts SET current_version_id = ? WHERE id = ?")
      .bind(v1.versionId, v1.artifactId)
      .run();
    const v4 = expectOk(
      await publish(storage, owner, { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [page("v4")] }),
    );
    expect(v4.number).toBe(4);
  });
});

describe("editing as an editor", () => {
  const storedBytes = async (userId: string) =>
    (await env.DB.prepare("SELECT COALESCE(SUM(bytes), 0) AS bytes FROM versions WHERE created_by = ?").bind(userId).first<{ bytes: number }>())!.bytes;
  const versionCount = async (userId: string) =>
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM versions WHERE created_by = ?").bind(userId).first<{ n: number }>())!.n;

  it("lets an editor with no invite publish, recorded and counted as theirs", async () => {
    const creator = await newUser({ canCreate: true });
    const editor = await newUser();
    const v1 = expectOk(await publish(storage, creator, { title: "Shared", format: "html", files: [page("v1")] }));
    await grant(v1.artifactId, editor, "editor");

    const creatorCount = await versionCount(creator.id);
    const creatorBytes = await storedBytes(creator.id);
    const v2 = expectOk(await publish(storage, editor, { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [page("v2")] }));

    const row = await env.DB.prepare("SELECT created_by, bytes FROM versions WHERE id = ?")
      .bind(v2.versionId)
      .first<{ created_by: string; bytes: number }>();
    expect(row?.created_by).toBe(editor.id);
    expect(row?.bytes).toBeGreaterThan(0);
    expect(await versionCount(editor.id)).toBe(1);
    expect(await storedBytes(editor.id)).toBe(row?.bytes);
    expect(await versionCount(creator.id)).toBe(creatorCount);
    expect(await storedBytes(creator.id)).toBe(creatorBytes);
  });

  it("refuses a viewer, who can still view", async () => {
    const creator = await newUser({ canCreate: true });
    const viewer = await newUser();
    const v1 = expectOk(await publish(storage, creator, { title: "Shared", format: "html", files: [page("v1")] }));
    await grant(v1.artifactId, viewer, "viewer");
    expect(await publish(storage, viewer, { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [page("v2")] })).toEqual({
      ok: false,
      error: "not-creator",
    });
    expect((await openVersion(storage, viewer, v1.artifactId)).ok).toBe(true);
  });

  it("stops an editor when the creator is uninvited", async () => {
    const creator = await newUser({ canCreate: true });
    const editor = await newUser();
    const v1 = expectOk(await publish(storage, creator, { title: "Shared", format: "html", files: [page("v1")] }));
    await grant(v1.artifactId, editor, "editor");
    await env.DB.prepare("UPDATE users SET can_create = 0 WHERE id = ?").bind(creator.id).run();
    expect(await publish(storage, editor, { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [page("v2")] })).toEqual({
      ok: false,
      error: "creator-cannot-create",
    });
  });
});

describe("text replacements", () => {
  const change = (base: Ok, input: Omit<EditInput, "artifactId" | "baseVersionId">) =>
    publish(storage, owner, { artifactId: base.artifactId, baseVersionId: base.versionId, ...input });
  const replace = (path: string, oldText: string, newText: string) => ({ path, oldText, newText });
  const textOf = async (result: Ok, path: string) =>
    (await env.FILES.get(blobKey(result.contentId, (await manifestOf(result)).files[path]!.hash)))!.text();

  /** Runs an edit that must fail, and checks that it wrote nothing. */
  async function refusal(base: Ok, input: Omit<EditInput, "artifactId" | "baseVersionId">) {
    const before = await snapshot();
    const result = await change(base, input);
    expect(await snapshot()).toEqual(before);
    if (result.ok || result.error !== "invalid") throw new Error(`expected invalid, got ${JSON.stringify(result)}`);
    return result.issues;
  }

  it("apply in order, next to whole files and deletes, and store the note", async () => {
    const v1 = await create([page("one two"), file("a.css", "a{}", "text/css"), file("old.txt", "x"), file("kept.txt", "k")]);
    const v2 = expectOk(
      await change(v1, {
        edits: [replace("index.html", "one", "three"), replace("a.css", "{}", "{b:c}"), replace("index.html", "three two", "four")],
        files: [file("new.txt", "n")],
        deletePaths: ["old.txt"],
        note: " Reworded ",
      }),
    );
    expect(await textOf(v2, "index.html")).toBe("<h1>four</h1>");
    expect(await textOf(v2, "a.css")).toBe("a{b:c}");
    const { files } = await manifestOf(v2);
    expect(Object.keys(files).sort()).toEqual(["a.css", "index.html", "kept.txt", "new.txt"]);
    expect(files["a.css"]!.contentType).toBe("text/css");
    expect(v2.changed.map((f) => f.path).sort()).toEqual(["a.css", "index.html", "new.txt"]);
    const row = await env.DB.prepare("SELECT note FROM versions WHERE id = ?").bind(v2.versionId).first();
    expect(row).toEqual({ note: "Reworded" });
    // The old version is untouched.
    expect(await textOf(v1, "index.html")).toBe("<h1>one two</h1>");
  });

  it("keep everything else exactly, and treat the text literally", async () => {
    const v1 = await create([page("x"), file("a.txt", "\ufeffé\r\n.* here\r\n")]);
    const v2 = expectOk(await change(v1, { edits: [replace("a.txt", ".* here", "$& $1 $$")] }));
    const bytes = await (await env.FILES.get(blobKey(v2.contentId, (await manifestOf(v2)).files["a.txt"]!.hash)))!.arrayBuffer();
    expect(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)).toBe("\ufeffé\r\n$& $1 $$\r\n");
  });

  it("name every edit that fails, and change nothing", async () => {
    const v1 = await create([page("aaa b"), file("a.png", new Uint8Array([0x89, 0xff]), "image/png")]);
    const issues = await refusal(v1, {
      edits: [
        replace("index.html", " b", " c"),
        replace("index.html", "nope", "x"),
        // Matches that overlap count too.
        replace("index.html", "aa", "x"),
        replace("index.html", "", "x"),
        replace("index.html", "h1>a", "h1>a"),
        replace("constructor", "a", "b"),
        replace("a.png", "a", "b"),
      ],
      files: [file("fine.txt", "x")],
    });
    expect(issues).toEqual([
      { path: "index.html", message: expect.stringMatching(/^edit 2: old_text wasn't found/) },
      { path: "index.html", message: expect.stringMatching(/^edit 3: old_text matches more than once/) },
      { path: "index.html", message: "edit 4: old_text is empty" },
      { path: "index.html", message: "edit 5: old_text and new_text are the same" },
      { path: "constructor", message: expect.stringMatching(/^edit 6: no such file/) },
      { path: "a.png", message: expect.stringMatching(/^edit 7: the file isn't text/) },
    ]);
  });

  it("refuse a call that is partly wrong elsewhere", async () => {
    const v1 = await create([page("a"), file("b.txt", "b")]);
    const edits = [replace("index.html", "a", "z")];
    expect(await refusal(v1, { edits, deletePaths: ["nope.txt"] })).toMatchObject([{ path: "nope.txt" }]);
    expect(await refusal(v1, { edits, deletePaths: ["index.html"] })).toEqual([
      { path: "index.html", message: "path is both edited and deleted" },
    ]);
    expect(await refusal(v1, { edits, files: [page("whole")] })).toMatchObject([{ path: "index.html" }]);
    expect(await refusal(v1, { deletePaths: ["b.txt", "b.txt"] })).toEqual([{ path: "b.txt", message: "path is listed twice" }]);
    expect(await refusal(v1, { edits, note: "x".repeat(MAX_NOTE_LENGTH + 1) })).toHaveLength(1);
    expect(await refusal(v1, {})).toEqual([{ message: "there is nothing to change" }]);
  });

  it("are limited in number, as are the changed files", async () => {
    const v1 = await create([page("x"), file("n.txt", "0;")]);
    const edits = Array.from({ length: MAX_REPLACEMENTS_PER_EDIT }, (_, i) => replace("n.txt", `${i};`, `${i + 1};`));
    expect(await refusal(v1, { edits: [...edits, replace("n.txt", "50", "51")] })).toEqual([
      { message: "51 text replacements in one call. The limit is 50" },
    ]);
    expect(await refusal(v1, { edits, files: manyFiles(MAX_CHANGED_FILES_PER_EDIT) })).toEqual([
      { message: "21 files in one call. The limit is 20" },
    ]);
    const v2 = expectOk(await change(v1, { edits, files: manyFiles(MAX_CHANGED_FILES_PER_EDIT - 1) }));
    expect(await textOf(v2, "n.txt")).toBe("50;");
  });

  it("count the full new size of each changed file toward the text limit", async () => {
    const half = "a".repeat(MAX_TEXT_BYTES_PER_CALL / 2);
    const v1 = await create([page("x"), file("a.txt", `${half.slice(1)}!`)]);
    const v2 = expectOk(await change(v1, { files: [file("b.txt", `${half.slice(1)}!`)] }));
    const over = /bytes of text in one call/;
    const grow = [replace("a.txt", "!", "?"), replace("b.txt", "!", "??")];
    expect((await refusal(v2, { edits: grow }))[0]!.message).toMatch(over);
    expect((await refusal(v2, { edits: [grow[0]!], files: [file("c.txt", `${half}a`)] }))[0]!.message).toMatch(over);
    // Only the new size counts, so exactly 1 MB fits.
    expectOk(await change(v2, { edits: [grow[0]!, replace("b.txt", "!", "?")] }));
  });
});

describe("editing a themed version", () => {
  const LINK = `<link rel="stylesheet" href="_theme/theme.css">`;
  const html = (path: string) => ({ path, content: "<!doctype html><p>x", contentType: "text/html" });
  const contents = (result: Ok) => Object.fromEntries(result.changed.map((f) => [f.path, f.content]));

  it("links the theme from pages in files, once, and keeps the theme's files", async () => {
    const v1 = await create(applyTheme([html("index.html")]));
    const input = { artifactId: v1.artifactId, baseVersionId: v1.versionId };
    const v2 = expectOk(await publish(storage, owner, { ...input, files: [html("index.html"), html("sub/more.html")] }));
    expect(contents(v2)["index.html"]).toContain(LINK);
    expect(contents(v2)["sub/more.html"]).toContain(`href="../_theme/theme.css"`);
    const theme = ({ files }: Manifest) => Object.entries(files).filter(([path]) => path.startsWith("_theme/"));
    expect(theme(await manifestOf(v2))).toEqual(theme(await manifestOf(v1)));

    // A page that was read, changed, and sent back whole has the link already.
    const sentBack = contents(v2)["index.html"]!.replace("<p>x", "<p>y");
    const v3 = expectOk(
      await publish(storage, owner, { ...input, baseVersionId: v2.versionId, files: [file("index.html", sentBack, "text/html")] }),
    );
    expect(contents(v3)["index.html"]).toBe(sentBack);
  });

  it("adds the theme's script to a version from before there was one", async () => {
    const v1 = await create(applyTheme([html("index.html")]).filter(({ path }) => path !== "_theme/theme.js"));
    const v2 = expectOk(
      await publish(storage, owner, { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [html("more.html")] }),
    );
    expect(contents(v2)["more.html"]).toContain(`<script src="_theme/theme.js"></script>`);
    expect((await manifestOf(v2)).files["_theme/theme.js"]!.contentType).toBe("text/javascript; charset=utf-8");
  });

  it("leaves pages alone if the base version has no theme", async () => {
    const v1 = await create();
    const v2 = expectOk(
      await publish(storage, owner, { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [html("more.html")] }),
    );
    expect(contents(v2)["more.html"]).toBe(html("more.html").content);
  });

  it("refuses any change to the theme's folder", async () => {
    const v1 = await create(applyTheme([html("index.html")]));
    const path = "_theme/theme.css";
    for (const change of [
      { edits: [{ path, oldText: "a", newText: "b" }] },
      { files: [file(path, "x", "text/css")] },
      { deletePaths: [path] },
    ]) {
      const result = await publish(storage, owner, { artifactId: v1.artifactId, baseVersionId: v1.versionId, ...change });
      expect(result).toMatchObject({ ok: false, error: "invalid", issues: [{ path, message: expect.stringMatching(/reserved/) }] });
    }
    expect(await liveVersion(v1.artifactId)).toBe(v1.versionId);
  });
});

describe("conflicts", () => {
  it("rejects a stale base version and names the live one", async () => {
    const v1 = await create();
    const v2 = expectOk(
      await publish(storage, owner, { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [page("v2")] }),
    );
    const stale = await publish(storage, owner, {
      artifactId: v1.artifactId,
      baseVersionId: v1.versionId,
      files: [page("v3")],
    });
    expect(stale).toEqual({ ok: false, error: "conflict", liveVersionId: v2.versionId });
    expect(await liveVersion(v1.artifactId)).toBe(v2.versionId);
    expect(await count("versions")).toBe(2);
  });

  it("rejects in the D1 batch when another publish lands after the early check", async () => {
    const v1 = await create();
    let rival: Ok | undefined;
    // Run a competing publish while ours is writing its manifest.
    const racingFiles = {
      get: (key: string) => env.FILES.get(key),
      head: (key: string) => env.FILES.head(key),
      put: async (key: string, value: string | Uint8Array, options?: R2PutOptions) => {
        if (key.endsWith("manifest.json") && !rival) {
          rival = expectOk(
            await publish(storage, owner, { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [page("rival")] }),
          );
        }
        return env.FILES.put(key, value, options);
      },
    } as unknown as R2Bucket;

    const result = await publish(
      { DB: env.DB, FILES: racingFiles },
      owner,
      { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [page("mine")] },
    );
    expect(result).toEqual({ ok: false, error: "conflict", liveVersionId: rival?.versionId });
    expect(await liveVersion(v1.artifactId)).toBe(rival?.versionId);
    expect(await count("versions")).toBe(2);
  });
});

describe("R2 calls", () => {
  /** The storage, with every R2 call recorded. */
  function recorded() {
    const calls: string[] = [];
    const record = (name: "get" | "put" | "head") => (key: string, ...rest: unknown[]) => {
      calls.push(`${name} ${key.includes("/blobs/") ? "blob" : "manifest"}`);
      return (env.FILES[name] as (...args: unknown[]) => unknown)(key, ...rest);
    };
    const files = { get: record("get"), put: record("put"), head: record("head") } as unknown as R2Bucket;
    return { calls, storage: { DB: env.DB, FILES: files } };
  }

  it("create writes each new blob once", async () => {
    const { calls, storage } = recorded();
    const files = [page("x"), file("a.txt", "same"), file("b.txt", "same")];
    expectOk(await publish(storage, owner, { title: "T", format: "html", files }));
    expect(calls).toEqual(["head blob", "head blob", "put blob", "put blob", "put manifest"]);
  });

  it("edit writes only blobs that the base version doesn't have", async () => {
    const v1 = await create([page("x"), file("a.txt", "a")]);
    const { calls, storage } = recorded();
    const files = [page("x"), file("copy-of-a.txt", "a"), file("new.txt", "new")];
    expectOk(await publish(storage, owner, { artifactId: v1.artifactId, baseVersionId: v1.versionId, files }));
    expect(calls).toEqual(["get manifest", "head blob", "put blob", "put manifest"]);
  });

  it("edit skips a blob that already exists from an older version", async () => {
    const v1 = await create([page("x"), file("a.txt", "old")]);
    const v2 = expectOk(
      await publish(storage, owner, { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [file("a.txt", "new")] }),
    );
    const { calls, storage: recordedStorage } = recorded();
    expectOk(
      await publish(recordedStorage, owner, { artifactId: v1.artifactId, baseVersionId: v2.versionId, files: [file("a.txt", "old")] }),
    );
    expect(calls).toEqual(["get manifest", "head blob", "put manifest"]);
  });

  it("writes blobs in parallel, with at most 8 in flight", async () => {
    let active = 0;
    let most = 0;
    const delayed = {
      get: (key: string) => env.FILES.get(key),
      head: (key: string) => env.FILES.head(key),
      put: async (key: string, value: string | Uint8Array, options?: R2PutOptions) => {
        active++;
        most = Math.max(most, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        try {
          return await env.FILES.put(key, value, options);
        } finally {
          active--;
        }
      },
    } as unknown as R2Bucket;
    const files = [page("x"), ...Array.from({ length: 20 }, (_, i) => file(`f${i}.txt`, `unique-${i}`))];
    expectOk(await publish({ DB: env.DB, FILES: delayed }, owner, { title: "T", format: "html", files }));
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
  });

  it("caches manifests, returns a fresh map, and reuses the cache from edit", async () => {
    const v1 = await create([page("x")]);
    const { calls, storage } = recorded();
    const first = await openVersion(storage, owner, v1.artifactId);
    expect(first.ok).toBe(true);
    if (first.ok) first.version.files.delete("index.html");
    const second = await openVersion(storage, owner, v1.artifactId);
    expect(second.ok && second.version.files.has("index.html")).toBe(true);
    expect(calls).toEqual(["get manifest"]);

    const edited = await publish(storage, owner, {
      artifactId: v1.artifactId,
      baseVersionId: v1.versionId,
      edits: [{ path: "index.html", oldText: "x", newText: "y" }],
    });
    expect(edited.ok).toBe(true);
    expect(calls).toEqual(["get manifest", "get blob", "head blob", "put blob", "put manifest"]);
  });

  it("edit reads a blob shared by two paths only once", async () => {
    const v1 = await create([page("x"), file("a.txt", "same"), file("b.txt", "same")]);
    const { calls, storage } = recorded();
    const edited = await publish(storage, owner, {
      artifactId: v1.artifactId,
      baseVersionId: v1.versionId,
      edits: [
        { path: "a.txt", oldText: "same", newText: "new" },
        { path: "b.txt", oldText: "same", newText: "new" },
      ],
    });
    expect(edited.ok).toBe(true);
    expect(calls).toEqual(["get manifest", "get blob", "head blob", "put blob", "put manifest"]);
  });

  it("edit fetches independent files in parallel", async () => {
    const v1 = await create([page("x"), file("a.txt", "a"), file("b.txt", "b")]);
    const pending: { key: string; resolve: (value: R2ObjectBody | null) => void }[] = [];
    const files = {
      get: (key: string) => {
        if (key.includes("/blobs/")) {
          return new Promise<R2ObjectBody | null>((resolve) => pending.push({ key, resolve }));
        }
        return env.FILES.get(key);
      },
      head: (key: string) => env.FILES.head(key),
      put: (key: string, value: string | Uint8Array | ReadableStream, options?: R2PutOptions) =>
        env.FILES.put(key, value, options),
    } as unknown as R2Bucket;
    const edited = publish(
      { DB: env.DB, FILES: files },
      owner,
      {
        artifactId: v1.artifactId,
        baseVersionId: v1.versionId,
        edits: [
          { path: "a.txt", oldText: "a", newText: "A" },
          { path: "b.txt", oldText: "b", newText: "B" },
        ],
      },
    );
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    for (const { key, resolve } of pending.splice(0)) resolve(await env.FILES.get(key));
    expect(await edited).toMatchObject({ ok: true });
  });
});

describe("failed publishes leave the live version unchanged", () => {
  it("when R2 fails to write the manifest", async () => {
    const v1 = await create();
    const failingFiles = {
      get: (key: string) => env.FILES.get(key),
      head: (key: string) => env.FILES.head(key),
      put: (key: string, value: string | Uint8Array, options?: R2PutOptions) =>
        key.endsWith("manifest.json") ? Promise.reject(new Error("injected R2 failure")) : env.FILES.put(key, value, options),
    } as unknown as R2Bucket;

    await expect(
      publish(
        { DB: env.DB, FILES: failingFiles },
        owner,
        { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [page("v2")] },
      ),
    ).rejects.toThrow("injected R2 failure");
    expect(await liveVersion(v1.artifactId)).toBe(v1.versionId);
    expect(await count("versions")).toBe(1);
  });

  it("when the D1 batch fails, the version insert is rolled back too", async () => {
    const v1 = await create();
    // Same database, but every batch ends with a statement that fails.
    const failingDb = {
      prepare: (query: string) => env.DB.prepare(query),
      batch: (statements: D1PreparedStatement[]) =>
        env.DB.batch([...statements, env.DB.prepare("INSERT INTO no_such_table VALUES (1)")]),
    } as unknown as D1Database;

    await expect(
      publish(
        { DB: failingDb, FILES: env.FILES },
        owner,
        { artifactId: v1.artifactId, baseVersionId: v1.versionId, files: [page("v2")] },
      ),
    ).rejects.toThrow();
    expect(await liveVersion(v1.artifactId)).toBe(v1.versionId);
    expect(await count("versions")).toBe(1);
  });

  it("when validation fails", async () => {
    const v1 = await create();
    const result = await publish(storage, owner, {
      artifactId: v1.artifactId,
      baseVersionId: v1.versionId,
      files: [page("v2"), file("../x", "x")],
    });
    expect(result).toMatchObject({ ok: false, error: "invalid" });
    expect(await liveVersion(v1.artifactId)).toBe(v1.versionId);
    expect(await count("versions")).toBe(1);
  });
});
