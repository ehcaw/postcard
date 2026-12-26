import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { randomId } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteArtifact } from "../src/delete";
import { publish } from "../src/publish";
import { startSession } from "../src/sessions";
import type { User } from "../src/users";
import { confirmRequest, setVisibility } from "../src/visibility";
import { accessHeaders, mockAccessKeys } from "./access-login";
import { grant, newUser, owner } from "./users";

const ORIGIN = "https://usepostcard.app";

afterEach(() => {
  vi.restoreAllMocks();
});

async function create(title = "Launch page") {
  const files = [{ path: "index.html", content: "hi", contentType: "text/html" }];
  const result = await publish(env, owner, { title, format: "html", files });
  if (!result.ok) throw new Error(result.error);
  return result.artifactId;
}

type Output = { url: string; visibility: string; confirm_url?: string; note: string };

async function connect() {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${env.MCP_SECRET}` } },
      fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    }),
  );
  return client;
}
const set = async (id: string, visibility: string) =>
  (await (await connect()).callTool({ name: "set_visibility", arguments: { id, visibility } })).structuredContent as Output;

/** Asks to widen, and returns the path of the confirmation page. */
async function ask(id: string, visibility = "unlisted") {
  const { confirm_url } = await set(id, visibility);
  expect(confirm_url).toMatch(/^https:\/\/usepostcard\.app\/confirm\/[a-z0-9]{20}$/);
  return new URL(confirm_url!).pathname;
}

const visibilityOf = async (id: string) =>
  (await env.DB.prepare("SELECT visibility FROM artifacts WHERE id = ?").bind(id).first<{ visibility: string }>())!.visibility;
const signedIn = async (user: User) => ({ cookie: (await startSession(env.DB, user.id, "session_x")).split(";")[0]! });

async function visit(path: string, headers: Record<string, string>, method = "GET") {
  const res = await exports.default.fetch(`${ORIGIN}${path}`, {
    method,
    headers: method === "POST" ? { origin: ORIGIN, ...headers } : headers,
  });
  return { status: res.status, headers: res.headers, html: await res.text() };
}

describe("set_visibility", () => {
  it("widens only after the creator presses the button", async () => {
    const id = await create(`<b>Launch</b>`);
    const asked = await set(`${ORIGIN}/a/${id}`, "unlisted");
    expect(asked).toMatchObject({ url: `${ORIGIN}/a/${id}`, visibility: "private", note: expect.stringMatching(/Nothing has changed yet/) });
    const path = new URL(asked.confirm_url!).pathname;
    const me = await signedIn(owner);

    const page = await visit(path, me);
    expect(page.status).toBe(200);
    expect(page.html).toContain("Make this unlisted?");
    expect(page.html).toContain("&lt;b&gt;Launch&lt;/b&gt;");
    expect(page.html).not.toContain("<b>Launch");
    expect(page.html).toContain("later versions");
    expect(page.html).toContain(`<form method="post" action="${path}">`);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(page.headers.get("x-robots-tag")).toBe("noindex");
    await visit(path, me, "HEAD");
    expect(await visibilityOf(id)).toBe("private");
    expect((await visit(`/a/${id}`, {})).status).toBe(403);

    const done = await visit(path, me, "POST");
    expect(done.status).toBe(200);
    expect(done.html).toContain("Now unlisted");
    expect(done.html).toContain(`href="/a/${id}"`);
    expect(await visibilityOf(id)).toBe("unlisted");
    expect((await visit(`/a/${id}`, {})).status).toBe(200);
  });

  it("shows the visibility in list and read", async () => {
    const id = await create();
    await visit(await ask(id, "public"), await signedIn(owner), "POST");
    const client = await connect();
    const list = (await client.callTool({ name: "list", arguments: {} })).structuredContent as { artifacts: { id: string }[] };
    expect(list.artifacts.find((a) => a.id === id)).toMatchObject({ visibility: "public" });
    const read = (await client.callTool({ name: "read", arguments: { id } })).content as { text: string }[];
    expect(JSON.parse(read[0]!.text)).toMatchObject({ visibility: "public" });
  });

  it.each([
    ["private", "unlisted", false], ["private", "public", false], ["unlisted", "public", false],
    ["unlisted", "private", true], ["public", "private", true], ["public", "unlisted", true],
    ["private", "private", true], ["unlisted", "unlisted", true], ["public", "public", true],
  ])("from %s to %s, at once: %s", async (from, to, atOnce) => {
    const id = await create();
    await env.DB.prepare("UPDATE artifacts SET visibility = ? WHERE id = ?").bind(from, id).run();
    const result = await set(id, to);
    expect(result.visibility).toBe(atOnce ? to : from);
    expect(result.confirm_url === undefined).toBe(atOnce);
    expect(await visibilityOf(id)).toBe(atOnce ? to : from);
  });

  it("can't be widened by repeating calls", async () => {
    const id = await create();
    for (const visibility of ["unlisted", "public", "unlisted", "private", "public", "public"]) await set(id, visibility);
    expect(await visibilityOf(id)).toBe("private");
  });
});

describe("a confirmation that is refused", () => {
  /** Neither opening the page nor pressing the button works. */
  async function expectRefused(path: string, headers: Record<string, string>, status = 404) {
    for (const method of ["GET", "POST"]) {
      const { status: got, html } = await visit(path, headers, method);
      expect(got, method).toBe(status);
      expect(html).not.toContain("Launch page");
    }
  }

  it("expired", async () => {
    const id = await create();
    const path = await ask(id);
    const now = Date.now();
    const me = await signedIn(owner);
    vi.spyOn(Date, "now").mockReturnValue(now + 14 * 60 * 1000);
    expect((await visit(path, me)).status).toBe(200);
    vi.spyOn(Date, "now").mockReturnValue(now + 15 * 60 * 1000 + 1000);
    await expectRefused(path, me);
    expect(await visibilityOf(id)).toBe("private");
  });

  it("already used, even after going back to private", async () => {
    const id = await create();
    const path = await ask(id);
    const me = await signedIn(owner);
    expect((await visit(path, me, "POST")).status).toBe(200);
    await expectRefused(path, me);
    await set(id, "private");
    await expectRefused(path, me);
    expect(await visibilityOf(id)).toBe("private");
  });

  it("used twice at the same moment", async () => {
    const id = await create();
    const requested = await setVisibility(env.DB, owner, id, "public");
    const requestId = requested.ok ? requested.requestId! : "";
    const results = await Promise.all([1, 2, 3].map(() => confirmRequest(env.DB, owner, requestId)));
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });

  it("replaced by a newer request, or cancelled by a call that narrows", async () => {
    const id = await create();
    const me = await signedIn(owner);
    const first = await ask(id, "public");
    const second = await ask(id, "unlisted");
    await expectRefused(first, me);
    await set(id, "private");
    await expectRefused(second, me);
    expect(await visibilityOf(id)).toBe("private");
  });

  it("for a deleted artifact", async () => {
    const id = await create();
    const path = await ask(id);
    await deleteArtifact(env, owner, id);
    await expectRefused(path, await signedIn(owner));
    expect(await visibilityOf(id)).toBe("private");
  });

  it("someone else's, which looks like one that doesn't exist, and stays usable", async () => {
    const id = await create();
    const path = await ask(id);
    const friend = await newUser();
    await grant(id, friend);
    const them = await signedIn(friend);
    await expectRefused(path, them);
    const [requestId, missingId] = [path.slice("/confirm/".length), randomId()];
    expect((await visit(path, them)).html.replaceAll(requestId, "ID")).toBe(
      (await visit(`/confirm/${missingId}`, them)).html.replaceAll(missingId, "ID"),
    );
    expect((await visit(path, await signedIn(owner), "POST")).status).toBe(200);
  });

  it("without a web session, whatever else is sent", async () => {
    mockAccessKeys();
    const id = await create();
    const path = await ask(id);
    for (const headers of [{}, { authorization: `Bearer ${env.MCP_SECRET}` }, await accessHeaders()] as Record<string, string>[]) {
      await expectRefused(path, headers, 403);
    }
    expect((await visit(path, {})).html).toContain(`/auth/login?return_to=${encodeURIComponent(path)}`);
    expect(await visibilityOf(id)).toBe("private");
  });

  it.each(["https://evil.example", "https://humble-dolphin.pointer.ink", "null"])("sent from %s", async (origin) => {
    const id = await create();
    const path = await ask(id);
    expect((await visit(path, { ...(await signedIn(owner)), origin }, "POST")).status).toBe(403);
    expect(await visibilityOf(id)).toBe("private");
  });
});
