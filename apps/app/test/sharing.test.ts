import { randomId } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { authorize } from "../src/permissions";
import { publish } from "../src/publish";
import { startSession } from "../src/sessions";
import { setRole, share } from "../src/sharing";
import { signInUser, type User } from "../src/users";
import { connect } from "./mcp-client";
import { owner } from "./users";

const ORIGIN = "https://usepostcard.app";

async function create() {
  const files = [{ path: "index.html", content: "hi", contentType: "text/html" }];
  const result = await publish(env, owner, { title: "Secret plan", format: "html", files });
  if (!result.ok) throw new Error(result.error);
  return result.artifactId;
}

type Output = { url: string; visibility: string; shared_with: string[]; editors: string[]; note: string };

/** Calls a tool as the owner, with a real MCP client. */
async function call(name: "share" | "revoke", id: string, email: string, extra: Record<string, unknown> = {}) {
  const client = await connect();
  const result = await client.callTool({ name, arguments: { id, email, ...extra } });
  return { isError: result.isError === true, text: JSON.stringify(result.content), output: result.structuredContent as Output };
}

const signUp = (email: string) => signInUser(env.DB, `user_${randomId()}`, email);

async function open(id: string, user: User) {
  const cookie = (await startSession(env.DB, user.id, "session_x")).split(";")[0]!;
  const res = await exports.default.fetch(`${ORIGIN}/a/${id}`, { headers: { cookie } });
  return { status: res.status, html: await res.text() };
}
const canView = async (id: string, user: User) => (await authorize(env.DB, user, "view", id)).ok;
const newEmail = () => `${randomId()}@example.com`;

describe("share and revoke", () => {
  it("let a new account with the right email in, and nobody else, until it is revoked", async () => {
    const id = await create();
    const other = await create();
    const email = newEmail();
    const shared = await call("share", `${ORIGIN}/a/${id}`, ` ${email.toUpperCase()} `);
    expect(shared.output).toEqual({
      url: `${ORIGIN}/a/${id}`,
      visibility: "private",
      shared_with: [email],
      editors: [],
      note: expect.stringMatching(/No email was sent/),
    });

    // Both make their accounts after the artifact was shared.
    const workosId = `user_${randomId()}`;
    const friend = await signInUser(env.DB, workosId, email.toUpperCase());
    const stranger = await signUp(newEmail());
    expect((await open(id, friend)).html).toContain("<iframe");
    expect((await open(id, stranger)).status).toBe(404);
    expect((await open(other, friend)).status).toBe(404);

    const revoked = await call("revoke", id, email);
    expect(revoked.output).toMatchObject({ shared_with: [], note: expect.stringMatching(/up to an hour/) });
    const refused = await open(id, friend);
    expect(refused.status).toBe(404);
    expect(refused.html).toContain("Artifact not found");
    // Signing in again doesn't bring it back.
    await signInUser(env.DB, workosId, email);
    expect(await canView(id, friend)).toBe(false);
  });

  it("link an account that already exists right away, without saying that it does", async () => {
    const id = await create();
    const [known, unknown] = [newEmail(), newEmail()];
    const friend = await signUp(known);
    const first = await call("share", id, known);
    expect(await canView(id, friend)).toBe(true);
    await call("revoke", id, known);
    const second = await call("share", id, unknown);
    expect(second.text.replaceAll(unknown, "X")).toBe(first.text.replaceAll(known, "X"));
  });

  it("can be repeated", async () => {
    const id = await create();
    const [email, other] = [newEmail(), newEmail()];
    const friend = await signUp(email);
    await call("share", id, email);
    const both = await call("share", id, other);
    expect([...both.output.shared_with].sort()).toEqual([email, other].sort());
    expect((await call("share", id, email)).output.shared_with).toEqual(both.output.shared_with);
    expect(await canView(id, friend)).toBe(true);

    expect((await call("revoke", id, email)).output.shared_with).toEqual([other]);
    const again = await call("revoke", id, email);
    expect(again.isError).toBe(false);
    expect(again.output).toMatchObject({ shared_with: [other], note: expect.stringMatching(/wasn't shared with/) });
  });

  it("shares as an editor, and keeps or changes the role only when asked", async () => {
    const id = await create();
    const [email, other] = [newEmail(), newEmail()];
    const editor = await signUp(email);
    const shared = await call("share", id, email, { role: "editor" });
    expect(shared.output).toMatchObject({ shared_with: [email], editors: [email] });
    expect((await authorize(env.DB, editor, "edit", id)).ok).toBe(true);

    const kept = await call("share", id, email);
    expect(kept.output).toMatchObject({ shared_with: [email], editors: [email] });
    const viewer = await call("share", id, email, { role: "viewer" });
    expect(viewer.output).toMatchObject({ shared_with: [email], editors: [] });
    expect((await authorize(env.DB, editor, "edit", id)).ok).toBe(false);

    const added = await call("share", id, other, { role: "editor" });
    expect(added.output.shared_with).toEqual(expect.arrayContaining([email, other]));
    expect(added.output.editors).toEqual([other]);
  });

  it("changes a role without adding a grant", async () => {
    const id = await create();
    const email = newEmail();
    expect(await share(env.DB, owner, id, email, "editor")).toMatchObject({ ok: true, sharedWith: [email], editors: [email] });
    expect(await setRole(env.DB, owner, id, email, "viewer")).toEqual({
      ok: true,
      email,
      visibility: "private",
      sharedWith: [email],
      editors: [],
      changed: true,
    });
    expect(await setRole(env.DB, owner, id, email, "viewer")).toMatchObject({ changed: false, editors: [] });
    const stranger = newEmail();
    expect(await setRole(env.DB, owner, id, stranger, "editor")).toEqual({
      ok: true,
      email: stranger,
      visibility: "private",
      sharedWith: [email],
      editors: [],
      changed: false,
    });
    expect(await env.DB.prepare("SELECT 1 FROM grants WHERE artifact_id = ? AND email = ?").bind(id, stranger).first()).toBeNull();
    expect(await setRole(env.DB, owner, id, "nope", "editor")).toEqual({ ok: false, error: "bad-email" });
  });

  it("offers a role on share, not on revoke", async () => {
    const { tools } = await (await connect()).listTools();
    const properties = (name: string) =>
      (tools.find((tool) => tool.name === name)!.inputSchema.properties ?? {}) as Record<string, unknown>;
    expect(properties("share")).toHaveProperty("role");
    expect(properties("revoke")).not.toHaveProperty("role");
  });

  it("remove a grant that was never linked", async () => {
    const id = await create();
    const email = newEmail();
    await call("share", id, email);
    await call("revoke", id, email);
    expect(await canView(id, await signUp(email))).toBe(false);
  });

  it("say so if anyone with the link can still open it", async () => {
    const id = await create();
    await env.DB.prepare("UPDATE artifacts SET visibility = 'unlisted' WHERE id = ?").bind(id).run();
    const { output } = await call("revoke", id, newEmail());
    expect(output).toMatchObject({ visibility: "unlisted", note: expect.stringMatching(/anyone with the link can still open it/) });
  });

  it.each([
    "", "ada", "ada@", "@example.com", "ada@example", "a b@example.com", "a@b@example.com", "a@example..com",
    "a@example.com, b@example.com", "Ada <ada@example.com>", `${"a".repeat(250)}@example.com`,
  ])("refuse the address %j", async (email) => {
    const id = await create();
    for (const tool of ["share", "revoke"] as const) {
      const { isError, text } = await call(tool, id, email);
      expect(isError).toBe(true);
      expect(text).toMatch(/isn't an email address/);
    }
    expect(await env.DB.prepare("SELECT 1 FROM grants WHERE artifact_id = ?").bind(id).first()).toBeNull();
  });

  it("don't find a missing or deleted artifact", async () => {
    const id = await create();
    await env.DB.prepare("UPDATE artifacts SET deleted_at = 1 WHERE id = ?").bind(id).run();
    for (const target of ["nope", randomId(), id]) {
      for (const tool of ["share", "revoke"] as const) {
        expect((await call(tool, target, "a@example.com")).text).toMatch(/No artifact has that ID/);
      }
    }
  });
});

describe("an address that moves to another account", () => {
  it("keeps the first person's grant, and gives new ones to the new holder", async () => {
    const [before, after] = [await create(), await create()];
    const email = newEmail();
    const first = await signUp(email);
    await share(env.DB, owner, before, email);
    const second = await signUp(email);

    expect([await canView(before, first), await canView(before, second)]).toEqual([true, false]);
    await share(env.DB, owner, after, email);
    expect([await canView(after, first), await canView(after, second)]).toEqual([false, true]);
    // Sharing again moves the old grant, so open pages check again.
    const moved = await share(env.DB, owner, before, email);
    expect(moved).toMatchObject({ ok: true, moved: true, lostEdit: false });
    expect([await canView(before, first), await canView(before, second)]).toEqual([false, true]);
    expect(await share(env.DB, owner, before, email)).toMatchObject({ ok: true, moved: false });
  });

  it("links waiting grants when an existing account changes its address", async () => {
    const id = await create();
    const email = newEmail();
    const workosId = `user_${randomId()}`;
    const user = await signInUser(env.DB, workosId, newEmail());
    await share(env.DB, owner, id, email);
    expect(await canView(id, user)).toBe(false);
    expect(await signInUser(env.DB, workosId, email)).toEqual(user);
    expect(await canView(id, user)).toBe(true);
  });

  it("doesn't treat a lookalike letter as the real one", async () => {
    const id = await create();
    const name = randomId();
    await share(env.DB, owner, id, `k${name}@example.com`);
    // The Kelvin sign, which toLowerCase() turns into a k.
    expect(await canView(id, await signUp(`\u212a${name}@example.com`))).toBe(false);
  });
});
