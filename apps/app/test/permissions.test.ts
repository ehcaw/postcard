import { randomId } from "@postcard/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { deleteArtifact } from "../src/delete";
import { listArtifacts, openVersion } from "../src/library";
import { ACTIONS, authorize, can, type Access, type Action, type Role, type Visibility } from "../src/permissions";
import { publish } from "../src/publish";
import { revoke, share } from "../src/sharing";
import { signInUser, type User } from "../src/users";
import { setVisibility } from "../src/visibility";
import { listVersions, rollback } from "../src/versions";
import { grant, newUser, owner, OWNER_WORKOS_ID } from "./users";

const person = (id: string): User => ({ id, workspaceId: "same-workspace", canCreate: true, isAdmin: false });

const VISIBILITIES: Visibility[] = ["private", "unlisted", "public"];
const PEOPLE: [name: string, user: User | null, role: Role | null][] = [
  ["the creator", person("creator"), null],
  ["a viewer", person("friend"), "viewer"],
  ["an editor", person("editor"), "editor"],
  ["another account", person("stranger"), null],
  ["a signed-out visitor", null, null],
];
/** Every action not listed here must be refused. */
const ALLOWED: Record<string, Record<Visibility, readonly Action[]>> = {
  "the creator": { private: ACTIONS, unlisted: ACTIONS, public: ACTIONS },
  "a viewer": { private: ["view"], unlisted: ["view"], public: ["view"] },
  "an editor": { private: ["view", "edit"], unlisted: ["view", "edit"], public: ["view", "edit"] },
  "another account": { private: [], unlisted: ["view"], public: ["view"] },
  "a signed-out visitor": { private: [], unlisted: ["view"], public: ["view"] },
};

describe("can", () => {
  const cases = PEOPLE.flatMap(([name, user, role]) =>
    VISIBILITIES.flatMap((visibility) =>
      ACTIONS.map((action) => {
        const allowed = ALLOWED[name]![visibility].includes(action);
        return { name, user, action, visibility, allowed, access: { createdBy: "creator", visibility, role } as Access };
      }),
    ),
  );

  it.each(cases)("$name, $action, $visibility: $allowed", ({ user, action, access, allowed }) => {
    expect(can(user, action, access)).toBe(allowed);
  });

  it("treats an unknown visibility as private", () => {
    expect(can(person("stranger"), "view", { createdBy: "creator", visibility: "?" as Visibility, role: null })).toBe(false);
  });
});

const files = (content: string) => [{ path: "index.html", content, contentType: "text/html" }];

/** The owner's artifact, with two versions. */
async function artifact(visibility: Visibility = "private") {
  const v1 = await publish(env, owner, { title: "Mine", format: "html", files: files("v1") });
  if (!v1.ok) throw new Error(v1.error);
  const id = v1.artifactId;
  const v2 = await publish(env, owner, { artifactId: id, baseVersionId: v1.versionId, files: files("v2") });
  if (!v2.ok) throw new Error(v2.error);
  await env.DB.prepare("UPDATE artifacts SET visibility = ? WHERE id = ?").bind(visibility, id).run();
  return { id, old: v1.versionId, live: v2.versionId };
}

const grants = async (id: string) =>
  (await env.DB.prepare("SELECT * FROM grants WHERE artifact_id = ?").bind(id).all()).results;
const row = (id: string) => env.DB.prepare("SELECT * FROM artifacts WHERE id = ?").bind(id).first();

/** Tries everything only the creator may do, and checks that nothing changed. */
async function expectRefused(user: User, { id, old, live }: Awaited<ReturnType<typeof artifact>>, error: string) {
  const before = await row(id);
  const grantsBefore = await grants(id);
  const refusal = { ok: false, error };
  expect(await openVersion(env, user, id, old)).toEqual(refusal);
  expect(await listVersions(env.DB, user, id)).toEqual(refusal);
  expect(await publish(env, user, { artifactId: id, baseVersionId: live, files: files("bad") })).toEqual(refusal);
  expect(await rollback(env.DB, user, id, old, live)).toEqual(refusal);
  expect(await deleteArtifact(env, user, id)).toEqual(refusal);
  expect(await share(env.DB, user, id, "x@example.com")).toEqual(refusal);
  // The answer doesn't depend on the address, not even a bad one.
  expect(await share(env.DB, user, id, "x")).toEqual(refusal);
  expect(await revoke(env.DB, user, id, `${user.id}@example.com`)).toEqual(refusal);
  expect(await grants(id)).toEqual(grantsBefore);
  for (const visibility of VISIBILITIES) {
    expect(await setVisibility(env.DB, user, id, visibility)).toEqual(refusal);
  }
  expect(await env.DB.prepare("SELECT 1 FROM visibility_requests WHERE artifact_id = ?").bind(id).first()).toBeNull();
  expect(await row(id)).toEqual(before);
}

describe("access in storage", () => {
  it("hides a private artifact from other accounts, as if it didn't exist", async () => {
    const mine = await artifact();
    const stranger = await newUser({ canCreate: true });
    expect(await openVersion(env, stranger, mine.id)).toEqual({ ok: false, error: "no-artifact" });
    expect(await openVersion(env, stranger, randomId())).toEqual({ ok: false, error: "no-artifact" });
    expect(await authorize(env.DB, null, "view", mine.id)).toEqual({ ok: false, error: "no-artifact" });
    await expectRefused(stranger, mine, "no-artifact");
  });

  it("lets a person with a grant read the live version, and nothing more", async () => {
    const mine = await artifact();
    const other = await artifact();
    const friend = await newUser();
    await grant(mine.id, friend);
    expect(await openVersion(env, friend, mine.id)).toMatchObject({ ok: true, version: { versionId: mine.live } });
    expect(await openVersion(env, friend, mine.id, mine.live)).toMatchObject({ ok: true });
    // A made-up version ID gets the same answer as a real one.
    expect(await openVersion(env, friend, mine.id, randomId())).toEqual({ ok: false, error: "not-creator" });
    await expectRefused(friend, mine, "not-creator");
    // The grant is for one artifact, and one person.
    expect(await openVersion(env, friend, other.id)).toEqual({ ok: false, error: "no-artifact" });
    expect(await openVersion(env, await newUser(), mine.id)).toEqual({ ok: false, error: "no-artifact" });
  });

  it("ignores a grant that isn't linked to an account", async () => {
    const mine = await artifact();
    const user = await newUser();
    await env.DB.prepare("INSERT INTO grants (artifact_id, email, created_at) VALUES (?, ?, 0)")
      .bind(mine.id, `${user.id}@example.com`)
      .run();
    for (const visitor of [user, null]) {
      expect(await authorize(env.DB, visitor, "view", mine.id)).toEqual({ ok: false, error: "no-artifact" });
    }
  });

  it("opens unlisted and public artifacts to everyone, for viewing only", async () => {
    for (const visibility of ["unlisted", "public"] as const) {
      const mine = await artifact(visibility);
      expect(await authorize(env.DB, null, "view", mine.id)).toMatchObject({ ok: true });
      const stranger = await newUser();
      expect(await openVersion(env, stranger, mine.id)).toMatchObject({ ok: true });
      await expectRefused(stranger, mine, "not-creator");
    }
  });

  it("hides a deleted artifact from everyone, and lets only the creator delete it again", async () => {
    const mine = await artifact("public");
    expect(await deleteArtifact(env, owner, mine.id)).toMatchObject({ ok: true });
    const friend = await newUser();
    await grant(mine.id, friend);
    for (const user of [owner, friend, null]) {
      expect(await authorize(env.DB, user, "view", mine.id)).toEqual({ ok: false, error: "no-artifact" });
    }
    expect(await deleteArtifact(env, friend, mine.id)).toEqual({ ok: false, error: "no-artifact" });
    expect(await deleteArtifact(env, owner, mine.id)).toMatchObject({ ok: true });
  });

  it("creates under the account's own ID and workspace, and lists only its own artifacts", async () => {
    const mine = await artifact("public");
    const other = await newUser({ canCreate: true });
    await grant(mine.id, other);
    const made = await publish(env, other, { title: "Theirs", format: "html", files: files("x") });
    if (!made.ok) throw new Error(made.error);
    expect(await row(made.artifactId)).toMatchObject({ created_by: other.id, workspace_id: other.workspaceId });

    const ids = async (user: User) => (await listArtifacts(env.DB, user))!.artifacts.map((a) => a.id);
    expect(await ids(other)).toEqual([made.artifactId]);
    expect(await ids(owner)).toContain(mine.id);
    expect(await ids(owner)).not.toContain(made.artifactId);
  });
});

describe("migration", () => {
  it("makes the fixed user a normal account that can create, and keeps it when it is linked and signs in", async () => {
    expect(owner).toEqual({ id: "u0000000000000000001", workspaceId: "w0000000000000000001", canCreate: true, isAdmin: true });
    const { id } = await artifact();
    expect(await signInUser(env.DB, OWNER_WORKOS_ID, "Owner@example.com")).toEqual(owner);
    expect((await authorize(env.DB, owner, "delete", id)).ok).toBe(true);
    expect(await env.DB.prepare("SELECT id FROM users WHERE email = 'owner@example.com'").all()).toMatchObject({
      results: [{ id: owner.id }],
    });
  });

  it("refuses emails that aren't lowercase, and requests that would make an artifact private", async () => {
    const { id } = await artifact();
    const run = (sql: string, ...values: unknown[]) => env.DB.prepare(sql).bind(...values).run();
    await expect(run("INSERT INTO grants (artifact_id, email, created_at) VALUES (?, 'A@example.com', 0)", id)).rejects.toThrow(/CHECK/);
    await expect(
      run("INSERT INTO visibility_requests VALUES (?, ?, ?, 'private', 0)", randomId(), id, owner.id),
    ).rejects.toThrow(/CHECK/);
  });
});
