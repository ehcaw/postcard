import { randomId } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { authorize } from "../src/permissions";
import { publish } from "../src/publish";
import { CLOSE_CHECK } from "../src/socket";
import { connect, until } from "./sockets";
import { grant, newUser, owner, signedIn } from "./users";

const ORIGIN = "https://usepostcard.app";

async function create() {
  const files = [{ path: "index.html", content: "hi", contentType: "text/html" }];
  const result = await publish(env, owner, { title: "Plan", format: "html", files });
  if (!result.ok) throw new Error(result.error);
  return result.artifactId;
}

async function send(id: string, fields: Record<string, string>, headers?: Record<string, string>) {
  const res = await exports.default.fetch(`${ORIGIN}/share/${id}`, {
    method: "POST",
    headers: { origin: ORIGIN, ...(headers ?? (await signedIn(owner))) },
    body: new URLSearchParams(fields),
  });
  const text = await res.text();
  const body = res.headers.get("content-type")?.includes("json") ? (JSON.parse(text) as { note: string; html?: string }) : null;
  return { status: res.status, note: body?.note, html: body?.html };
}

const open = async (id: string, headers: Record<string, string>) => {
  const res = await exports.default.fetch(`${ORIGIN}/a/${id}`, { headers });
  return { csp: res.headers.get("content-security-policy")!, html: await res.text() };
};
const visibilityOf = (id: string) => env.DB.prepare("SELECT visibility FROM artifacts WHERE id = ?").bind(id).first("visibility");
const grantsOf = async (id: string) =>
  (await env.DB.prepare("SELECT email FROM grants WHERE artifact_id = ?").bind(id).all()).results.map((row) => row.email);

describe("the Share popover", () => {
  it("is only on the creator's page", async () => {
    const id = await create();
    const friend = await newUser();
    await grant(id, friend);
    const mine = await open(id, await signedIn(owner));
    expect(mine.html).toContain('popovertarget="share"');
    expect(mine.html).toContain(`${friend.id}@example.com`);
    expect(mine.html).toContain('value="private" checked');
    expect(mine.csp).toContain("connect-src 'self'");

    await env.DB.prepare("UPDATE artifacts SET visibility = 'public' WHERE id = ?").bind(id).run();
    for (const headers of [{}, await signedIn(await newUser()), await signedIn(friend)] as Record<string, string>[]) {
      const theirs = await open(id, headers);
      expect(theirs.html).toContain("<iframe");
      expect(theirs.html).not.toContain("popover");
      expect(theirs.csp).not.toContain("connect-src");
    }
    expect((await open(id, {})).html).not.toContain(friend.id);
  });

  it("adds and removes people", async () => {
    const id = await create();
    const friend = await newUser();
    const email = `${friend.id}@example.com`;
    const added = await send(id, { add: ` ${email.toUpperCase()} ` });
    expect(added).toMatchObject({ status: 200, note: `Added ${email}. Send them the link` });
    expect(added.html).toContain(`value="${email}"`);
    expect((await authorize(env.DB, friend, "view", id)).ok).toBe(true);

    const removed = await send(id, { remove: email });
    expect(removed).toMatchObject({ status: 200, note: `Removed ${email}` });
    expect(removed.html).not.toContain(email);
    expect((await authorize(env.DB, friend, "view", id)).ok).toBe(false);

    await send(id, { visibility: "unlisted" });
    expect((await send(id, { remove: email })).note).toBe(`Removed ${email}. Anyone with the link can still open it.`);
  });

  it("makes someone an editor and takes it back, which disconnects open pages", async () => {
    const id = await create();
    const friend = await newUser();
    const email = `${friend.id}@example.com`;
    const roleOf = () => env.DB.prepare("SELECT role FROM grants WHERE artifact_id = ?").bind(id).first("role");

    const added = await send(id, { add: email, role: "editor" });
    expect(added).toMatchObject({ status: 200, note: `Added ${email}. Send them the link` });
    expect(await roleOf()).toBe("editor");
    expect(added.html).toContain(`data-email="${email}" aria-label="What ${email} can do"><option value="viewer">Can view</option><option value="editor" selected>`);
    expect((await authorize(env.DB, friend, "edit", id)).ok).toBe(true);

    // An editor's page stays open until the right is taken away.
    const page = await connect(`/live/${id}`, await signedIn(friend));
    expect((await send(id, { person: email, role: "editor" })).note).toBe(`${email} can edit now`);
    expect(page.closed()).toBeUndefined();
    const viewer = await send(id, { person: email, role: "viewer" });
    expect(viewer).toMatchObject({ status: 200, note: `${email} can only view now` });
    expect(viewer.html).toContain('<option value="viewer" selected>');
    expect(await roleOf()).toBe("viewer");
    expect((await authorize(env.DB, friend, "edit", id)).ok).toBe(false);
    await until(() => expect(page.closed()).toBe(CLOSE_CHECK));

    // Adding again with "Can view" takes it away too.
    await send(id, { person: email, role: "editor" });
    const again = await connect(`/live/${id}`, await signedIn(friend));
    expect((await send(id, { add: email, role: "viewer" })).note).toBe(`${email} can only view now`);
    expect(await roleOf()).toBe("viewer");
    await until(() => expect(again.closed()).toBe(CLOSE_CHECK));

    // A role that isn't one is refused, not read as "Can view".
    await send(id, { person: email, role: "editor" });
    expect((await send(id, { add: email, role: "owner" })).status).toBe(400);
    expect(await roleOf()).toBe("editor");
  });

  it("never adds a grant back with a role change", async () => {
    const id = await create();
    const email = "gone@example.com";
    await send(id, { add: email });
    await send(id, { remove: email });
    const late = await send(id, { person: email, role: "editor" });
    expect(late).toMatchObject({ status: 200, note: `${email} was removed, so nothing changed` });
    expect(await grantsOf(id)).toEqual([]);
    expect(late.html).not.toContain(email);
  });

  it("widens and narrows the visibility at once, and leaves no request behind", async () => {
    const id = await create();
    for (const visibility of ["unlisted", "public", "public", "unlisted", "private"]) {
      const saved = await send(id, { visibility });
      expect(saved.status).toBe(200);
      expect(saved.html).toContain(`value="${visibility}" checked`);
      expect(await visibilityOf(id)).toBe(visibility);
      expect(await env.DB.prepare("SELECT 1 FROM visibility_requests WHERE artifact_id = ?").bind(id).first()).toBeNull();
    }
  });

  it("escapes addresses", async () => {
    const id = await create();
    const { html } = await send(id, { add: `a'&b${randomId()}@example.com` });
    expect(html).toContain("a&#39;&amp;b");
    expect(html).not.toContain("a'&b");
  });

  it("refuses bad input", async () => {
    const id = await create();
    const fields_ = [
      { add: "ada" },
      { visibility: "everyone" },
      {},
      { person: "a@example.com" },
      { person: "ada", role: "editor" },
      { add: "a@example.com", role: "owner" },
      { add: "a@example.com", role: "" },
    ];
    for (const fields of fields_ as Record<string, string>[]) {
      const refused = await send(id, fields);
      expect(refused.status).toBe(400);
      expect(refused.html).toBeUndefined();
    }
    expect((await send(id, { add: "a".repeat(5000) })).status).toBe(413);
    expect(await grantsOf(id)).toEqual([]);
  });

  it("changes nothing for anyone else, or from another site", async () => {
    const id = await create();
    const friend = await newUser();
    await grant(id, friend);
    const stranger = await signedIn(await newUser());
    const attempts: [string, Record<string, string>, number][] = [
      [id, {}, 403],
      [id, { authorization: "Bearer x" }, 403],
      [id, await signedIn(friend), 404],
      [id, stranger, 404],
      [id, { ...(await signedIn(owner)), origin: "https://humble-dolphin.pointer.ink" }, 403],
    ];
    const changes: Record<string, string>[] = [
      { add: "a@example.com" },
      { remove: `${friend.id}@example.com` },
      { visibility: "public" },
      { person: `${friend.id}@example.com`, role: "editor" },
    ];
    for (const fields of changes) {
      for (const [target, headers, status] of attempts) expect((await send(target, fields, headers)).status).toBe(status);
      // A private artifact can't be told from a missing one.
      expect(await send(id, fields, stranger)).toEqual(await send(randomId(), fields, stranger));
    }
    expect(await visibilityOf(id)).toBe("private");
    expect(await grantsOf(id)).toEqual([`${friend.id}@example.com`]);
    expect(await env.DB.prepare("SELECT role FROM grants WHERE artifact_id = ?").bind(id).first("role")).toBe("viewer");
  });

  it("does nothing with a taken-down artifact, or a GET", async () => {
    const id = await create();
    const res = await exports.default.fetch(`${ORIGIN}/share/${id}`, { headers: await signedIn(owner) });
    expect(res.status).toBe(405);
    await env.DB.prepare("UPDATE artifacts SET taken_down_at = 1 WHERE id = ?").bind(id).run();
    expect((await send(id, { visibility: "public" })).status).toBe(404);
    expect(await visibilityOf(id)).toBe("private");
  });
});
