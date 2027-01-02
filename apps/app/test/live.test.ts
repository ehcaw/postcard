import { randomId } from "@postcard/shared";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleLiveRoute } from "../src/live";
import { publish } from "../src/publish";
import type { Room } from "../src/room";
import { CLOSE_CHECK, joinRoom } from "../src/socket";
import { updateMessage } from "./editor";
import { connect, until } from "./sockets";
import { grant, newUser, owner, signedIn } from "./users";

const ORIGIN = "https://usepostcard.app";

async function create(visibility = "private") {
  const made = await publish(env, owner, {
    title: "Plan",
    format: "html",
    files: [{ path: "index.html", content: "v1", contentType: "text/html" }],
  });
  if (!made.ok) throw new Error(made.error);
  await env.DB.prepare("UPDATE artifacts SET visibility = ? WHERE id = ?").bind(visibility, made.artifactId).run();
  return { id: made.artifactId, version: made.versionId, contentId: made.contentId };
}

const get = (id: string, headers: Record<string, string> = {}, method = "GET") =>
  exports.default.fetch(`${ORIGIN}/live/${id}`, { headers: { origin: ORIGIN, ...headers }, method });

describe("GET /live/<id>", () => {
  it("returns the live version with a fresh link, only to people who may view it", async () => {
    const { id, version, contentId } = await create();
    const friend = await newUser();
    await grant(id, friend);
    for (const user of [owner, friend]) {
      const res = await get(id, await signedIn(user));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = await res.json<{ version: string; src: string }>();
      expect(body.version).toBe(version);
      expect(body.src).toMatch(new RegExp(`^https://${contentId}\\.pointer\\.ink/t/[^/]+/index\\.html$`));
    }
    // A private artifact can't be told from a missing one.
    for (const headers of [{}, await signedIn(await newUser())] as Record<string, string>[]) {
      const [secret, missing] = [await get(id, headers), await get(randomId(), headers)];
      expect([secret.status, await secret.text()]).toEqual([missing.status, await missing.text()]);
      expect(secret.status).toBe(404);
    }
    expect((await get(id, await signedIn(owner), "POST")).status).toBe(405);
  });
});

describe("the live room", () => {
  it("refuses another site, a flood, and people without access", async () => {
    const { id, version } = await create();
    const path = `/live/${id}?version=${version}`;
    expect((await connect(path, { ...(await signedIn(owner)), origin: "https://humble-dolphin.pointer.ink" })).status).toBe(403);

    const url = new URL(`${ORIGIN}/live/${id}`);
    const limited = { ...env, LIVE_LIMIT: { limit: async () => ({ success: false }) } } as Env;
    const res = await handleLiveRoute(new Request(url, { headers: { "cf-connecting-ip": "192.0.2.1" } }), url, limited);
    expect(res.status).toBe(429);

    const stranger = await connect(path, await signedIn(await newUser()));
    await until(() => expect(stranger.closed()).toBe(CLOSE_CHECK));
    const missing = await connect(`/live/${randomId()}`);
    await until(() => expect(missing.closed()).toBe(CLOSE_CHECK));
  });

  it("tells a page that is already behind as soon as it connects, and leaves an up-to-date one alone", async () => {
    const { id, version } = await create("unlisted");
    const current = await connect(`/live/${id}?version=${version}`);
    const behind = await connect(`/live/${id}?version=${randomId()}`);
    await until(() => expect(behind.messages).toEqual(["check"]));
    expect(current.messages).toEqual([]);
  });

  it("never sends a viewer anything of the draft, and ignores what it writes", async () => {
    const { id, version } = await create("unlisted");
    const viewer = await connect(`/live/${id}?version=${version}`);

    const res = await joinRoom(env.ROOM.getByName(id), { role: "editor" });
    const editor = res.webSocket!;
    const editorMessages: unknown[] = [];
    editor.binaryType = "arraybuffer";
    editor.addEventListener("message", (event) => void editorMessages.push(event.data));
    editor.accept();

    await runInDurableObject(env.ROOM.getByName(id), (room: Room) => {
      room.document.getText("file:index.html").insert(0, "secret draft");
      room.broadcastCustomMessage("secret");
      room.broadcast("broadcast secret");
    });
    await until(() => {
      expect(editorMessages.filter((m) => typeof m === "string")).toContain("__YPS:secret");
      expect(editorMessages).toContain("broadcast secret");
      expect(editorMessages.filter((m) => typeof m !== "string").length).toBeGreaterThanOrEqual(2);
    });
    expect(viewer.messages).toEqual([]);

    viewer.socket!.send(updateMessage("index.html", "from a viewer"));
    viewer.close();
    await until(() => expect(viewer.closed()).toBeDefined());
    await runInDurableObject(env.ROOM.getByName(id), (room: Room) => {
      expect(room.document.getText("file:index.html").toString()).toBe("secret draft");
    });
    expect(viewer.messages).toEqual([]);
  });
});
