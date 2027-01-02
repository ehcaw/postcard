import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { announce } from "../src/announce";
import { publish } from "../src/publish";
import { CLOSE_CHECK, joinRoom } from "../src/socket";
import { connect as connectMcp } from "./mcp-client";
import { connect, until } from "./sockets";
import { newUser, owner, signedIn } from "./users";

const ORIGIN = "https://usepostcard.app";

async function create() {
  const made = await publish(env, owner, {
    title: "Plan",
    format: "html",
    files: [{ path: "index.html", content: "v1", contentType: "text/html" }],
  });
  if (!made.ok) throw new Error(made.error);
  await env.DB.prepare("UPDATE artifacts SET visibility = 'unlisted' WHERE id = ?").bind(made.artifactId).run();
  return { id: made.artifactId, version: made.versionId };
}

/** An open /a/<id> page, and an editor in the same room. */
async function pages(id: string, version: string) {
  const viewer = await connect(`/live/${id}?version=${version}`);
  const socket = (await joinRoom(env.ROOM.getByName(id), { role: "editor" })).webSocket!;
  const editor = { messages: [] as unknown[], code: undefined as number | undefined };
  socket.addEventListener("message", (event) => void editor.messages.push(event.data));
  socket.addEventListener("close", (event) => void (editor.code = event.code));
  socket.accept();
  return { viewer, editor };
}

async function mcp() {
  const client = await connectMcp();
  return async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    return result.structuredContent as Record<string, any>;
  };
}

const sharePopover = async (id: string, fields: Record<string, string>) =>
  exports.default.fetch(`${ORIGIN}/share/${id}`, {
    method: "POST",
    headers: { origin: ORIGIN, ...(await signedIn(owner)) },
    body: new URLSearchParams(fields),
  });

describe("announce", () => {
  it("tells viewers to check and editors that it was published, after edit and rollback", async () => {
    const call = await mcp();
    const { id, version } = await create();
    const { viewer, editor } = await pages(id, version);

    const edited = await call("edit", { id, base_version: version, edits: [{ path: "index.html", old_text: "v1", new_text: "v2" }] });
    await until(() => expect(viewer.messages).toEqual(["check"]));
    await until(() => expect(editor.messages).toContain("__YPS:published"));

    await call("rollback", { id, version, base_version: edited.version });
    await until(() => expect(viewer.messages).toEqual(["check", "check"]));
    expect(viewer.closed()).toBeUndefined();
  });

  it("closes every page after a change to who may open it", async () => {
    const call = await mcp();
    const friend = await newUser();
    const email = `${friend.id}@example.com`;
    const changes: [string, (id: string) => Promise<unknown>][] = [
      ["revoke", async (id) => {
        await call("share", { id, email });
        return call("revoke", { id, email });
      }],
      ["share: editor to viewer", async (id) => {
        await call("share", { id, email, role: "editor" });
        return call("share", { id, email, role: "viewer" });
      }],
      ["set_visibility", (id) => call("set_visibility", { id, visibility: "private" })],
      ["delete", (id) => call("delete", { id })],
      ["take_down", (id) => call("take_down", { id, reason: "Copied photo" })],
      ["Share popover: remove", async (id) => {
        await call("share", { id, email });
        return sharePopover(id, { remove: email });
      }],
      ["Share popover: private", (id) => sharePopover(id, { visibility: "private" })],
    ];
    for (const [name, change] of changes) {
      const { id, version } = await create();
      const { viewer, editor } = await pages(id, version);
      await change(id);
      await until(() => {
        expect(viewer.closed(), name).toBe(CLOSE_CHECK);
        expect(editor.code, name).toBe(CLOSE_CHECK);
      });
    }
  });

  it("leaves pages alone when nothing changed", async () => {
    const call = await mcp();
    const { id, version } = await create();
    await env.DB.prepare("UPDATE artifacts SET visibility = 'private' WHERE id = ?").bind(id).run();
    const viewer = await connect(`/live/${id}?version=${version}`, await signedIn(owner));
    await call("revoke", { id, email: "nobody@example.com" });
    await call("set_visibility", { id, visibility: "private" });
    // Pressing Save on an artifact that is already private.
    await sharePopover(id, { visibility: "private" });
    await call("set_visibility", { id, visibility: "public" }); // Only a request, until confirmed.
    await call("share", { id, email: "someone@example.com" });
    // Something that does reach the page, to know the ones before it had their chance.
    await announce(env, id, "published");
    await until(() => expect(viewer.messages).toEqual(["check"]));
    expect(viewer.closed()).toBeUndefined();
  });

  it("never throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...env, ROOM: { getByName: () => { throw new Error("down"); } } } as unknown as Env;
    await expect(announce(broken, "a".repeat(20), "access")).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
