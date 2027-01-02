import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { publish } from "../src/publish";
import { signInUser } from "../src/users";
import { owner } from "./users";

const ORIGIN = "https://usepostcard.app";
const PATH = `/a/${"x".repeat(20)}`;
const b64 = (value: object) => btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const sha256 = async (text: string) =>
  btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

const go = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  exports.default.fetch(`${ORIGIN}${path}`, { headers, method, redirect: "manual" });

/** The cookies a response sets, as a Cookie header. */
const cookies = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

let workos: ReturnType<typeof vi.spyOn<typeof globalThis, "fetch">>;
let reply: () => Response;
let sent: Record<string, string> | undefined;

function workosUser(id: string, email: string, verified = true) {
  reply = () =>
    Response.json({
      user: { id, email, email_verified: verified },
      access_token: `h.${b64({ sid: `session_${id}` })}.s`,
    });
}

beforeEach(() => {
  vi.restoreAllMocks();
  sent = undefined;
  workosUser("user_ada", "Ada@Example.com");
  workos = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(String(input)).toBe("https://api.workos.com/user_management/authenticate");
    sent = JSON.parse(String(init?.body));
    return reply();
  });
});

async function startLogin(path = PATH) {
  const res = await go(`/auth/login?return_to=${encodeURIComponent(path)}`);
  return { res, cookie: cookies(res), to: new URL(res.headers.get("location")!) };
}

async function signIn(path = PATH, extraCookie = "") {
  const { cookie, to } = await startLogin(path);
  return go(`/auth/callback?code=c1&state=${to.searchParams.get("state")}`, { cookie: `${cookie}; ${extraCookie}` });
}

const sessionCookie = (res: Response) => /__Host-session=[\w-]{43}/.exec(cookies(res))?.[0] ?? "";
const countSessions = async () => (await env.DB.prepare("SELECT count(*) AS n FROM sessions").first<{ n: number }>())!.n;

describe("signing in", () => {
  it("goes to WorkOS with state and PKCE, and returns to the original link", async () => {
    const { res, cookie, to } = await startLogin();
    expect(res.status).toBe(302);
    expect(to.origin + to.pathname).toBe("https://api.workos.com/user_management/authorize");
    expect(to.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");

    const back = await go(`/auth/callback?code=c1&state=${to.searchParams.get("state")}`, { cookie });
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe(PATH);
    expect(sent).toMatchObject({ code: "c1", client_id: "client_test", client_secret: "sk_test_fake" });
    expect(await sha256(sent!.code_verifier!)).toBe(to.searchParams.get("code_challenge"));
  });

  it("sets a locked-down cookie, and stores only its hash", async () => {
    const res = await signIn();
    const set = res.headers.getSetCookie().find((c) => c.startsWith("__Host-session="))!;
    for (const part of ["Path=/", "Secure", "HttpOnly", "SameSite=Lax", "Max-Age=604800"]) expect(set).toContain(part);
    expect(set).not.toContain("Domain");
    const id = sessionCookie(res).split("=")[1]!;
    const { results } = await env.DB.prepare("SELECT * FROM sessions").all();
    expect(JSON.stringify(results)).not.toContain(id);
    expect(results.map((r) => r.id_hash)).toContain(await sha256(id));
  });

  it("makes one account per WorkOS user, which can't create, and keeps its email current", async () => {
    const id = "user_once";
    workosUser(id, "First@Example.com");
    await signIn();
    workosUser(id, "second@example.com");
    await signIn();
    const { results } = await env.DB.prepare("SELECT * FROM users WHERE workos_user_id = ?").bind(id).all();
    expect(results).toMatchObject([{ email: "second@example.com", can_create: 0 }]);
  });

  it("doesn't give a new WorkOS user the account of someone with the same address", async () => {
    const a = await signInUser(env.DB, "user_a", "same@example.com");
    const b = await signInUser(env.DB, "user_b", "same@example.com");
    expect(b.id).not.toBe(a.id);
    expect(b.workspaceId).not.toBe(a.workspaceId);
  });

  it("ends the session it replaces", async () => {
    const old = sessionCookie(await signIn());
    const before = await countSessions();
    await signIn(PATH, old);
    expect(await countSessions()).toBe(before);
    expect((await go(PATH, { cookie: old })).status).toBe(403);
  });
});

describe("refused sign-ins", () => {
  it.each([
    "", "https://evil.example/", "//evil.example/", "/\\evil.example", "/a/../mcp", "/mcp", "/auth/logout",
    `${ORIGIN}${PATH}`, `${PATH}?x=1`, `${PATH}\n`, `/a/${"x".repeat(20)}/../../mcp`, `//evil.example${PATH}`,
  ])("return address %j", async (path) => {
    const res = await go(`/auth/login?return_to=${encodeURIComponent(path)}`);
    expect(res.status).toBe(400);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("a wrong, missing, or someone else's state", async () => {
    const before = await countSessions();
    const mine = await startLogin();
    const other = await startLogin();
    const state = mine.to.searchParams.get("state");
    for (const [query, cookie] of [
      ["code=c1&state=wrong", mine.cookie],
      ["code=c1", mine.cookie],
      [`code=c1&state=${state}`, ""],
      [`code=c1&state=${state}`, other.cookie],
    ] as const) {
      expect((await go(`/auth/callback?${query}`, { cookie })).status, query).toBe(400);
    }
    expect(workos).not.toHaveBeenCalled();
    expect(await countSessions()).toBe(before);
  });

  it("a login cookie with an outside return address", async () => {
    const { cookie, to } = await startLogin();
    const forged = cookie.replace(PATH, "//evil.example");
    expect((await go(`/auth/callback?code=c1&state=${to.searchParams.get("state")}`, { cookie: forged })).status).toBe(400);
  });

  it("an unverified email, without making an account", async () => {
    workosUser("user_unverified", "ada@example.com", false);
    const res = await signIn();
    expect(res.status).toBe(403);
    expect(sessionCookie(res)).toBe("");
    expect(await env.DB.prepare("SELECT 1 FROM users WHERE workos_user_id = 'user_unverified'").first()).toBeNull();
  });

  it("a code that WorkOS refuses, or a cancelled sign-in", async () => {
    reply = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    expect((await signIn()).status).toBe(400);
    const { cookie, to } = await startLogin();
    const cancelled = await go(`/auth/callback?error=access_denied&state=${to.searchParams.get("state")}`, { cookie });
    expect(cancelled.status).toBe(400);
  });

  it("everything while WorkOS is failing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    reply = () => Response.json({ error: "invalid_client" }, { status: 401 });
    const res = await signIn();
    expect(res.status).toBe(503);
    expect(sessionCookie(res)).toBe("");
  });
});

describe("sessions", () => {
  async function create() {
    const files = [{ path: "index.html", content: "hi", contentType: "text/html" }];
    const result = await publish({ DB: env.DB, FILES: env.FILES }, owner, { title: "Secret plan", format: "html", files });
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.artifactId;
  }

  it("open only what the account may view", async () => {
    const id = await create();
    const cookie = sessionCookie(await signIn());
    const refused = await go(`/a/${id}`, { cookie });
    expect(refused.status).toBe(404);
    const html = await refused.text();
    expect(html).not.toContain("Secret plan");
    expect(html).toContain("ada@example.com");

    await env.DB.prepare(
      "INSERT INTO grants SELECT ?, email, id, 0, 'viewer' FROM users WHERE workos_user_id = 'user_ada'",
    ).bind(id).run();
    expect(await (await go(`/a/${id}`, { cookie })).text()).toContain("Secret plan");
  });

  it("stop when they expire", async () => {
    const cookie = sessionCookie(await signIn());
    expect((await go(PATH, { cookie })).status).toBe(404);
    await env.DB.prepare("UPDATE sessions SET expires_at = ?").bind(Date.now() - 1).run();
    const res = await go(PATH, { cookie });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain(`/auth/login?return_to=${encodeURIComponent(PATH)}`);
  });

  it("don't accept made-up cookies", async () => {
    for (const value of ["", "x", "A".repeat(43)]) {
      expect((await go(PATH, { cookie: `__Host-session=${value}` })).status).toBe(403);
    }
  });
});

describe("signing out", () => {
  it("ends the session here and at WorkOS", async () => {
    const cookie = sessionCookie(await signIn());
    const res = await go("/auth/logout", { cookie, origin: ORIGIN }, "POST");
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-session=;.*Max-Age=0/);
    const next = new URL(res.headers.get("refresh")!.replace("0; url=", ""));
    expect(next.origin + next.pathname).toBe("https://api.workos.com/user_management/sessions/logout");
    expect(Object.fromEntries(next.searchParams)).toEqual({
      session_id: "session_user_ada",
      return_to: `${ORIGIN}/auth/signed-out`,
    });
    expect((await go(PATH, { cookie })).status).toBe(403);
  });

  it.each<[string, Record<string, string>]>([
    ["another site", { origin: "https://evil.example" }],
    ["an artifact", { origin: "https://humble-dolphin.pointer.ink" }],
    ["a hidden origin", { origin: "null" }],
    ["no origin", {}],
  ])("is refused from %s", async (_name, headers) => {
    const cookie = sessionCookie(await signIn());
    expect((await go("/auth/logout", { cookie, ...headers }, "POST")).status).toBe(403);
    expect((await go(PATH, { cookie })).status).toBe(404);
  });

  it("can't be done with a link", async () => {
    const cookie = sessionCookie(await signIn());
    expect((await go("/auth/logout", { cookie })).status).toBe(404);
    expect((await go(PATH, { cookie })).status).toBe(404);
  });
});

describe("switching account", () => {
  const SWITCH = `/auth/switch?return_to=${encodeURIComponent(PATH)}`;

  it("signs out at WorkOS, asks for a sign-in, and returns to the link as the new account", async () => {
    const old = sessionCookie(await signIn());
    const denied = await (await go(PATH, { cookie: old })).text();
    expect(denied).toContain("Signed in as ada@example.com");
    expect(denied).toContain(`formaction="${SWITCH}"`);

    const res = await go(SWITCH, { cookie: old, origin: ORIGIN }, "POST");
    expect(res.status).toBe(200);
    const next = new URL(res.headers.get("refresh")!.replace("0; url=", ""));
    expect(next.pathname).toBe("/user_management/sessions/logout");
    // The registered address, exactly.
    expect(next.searchParams.get("return_to")).toBe(`${ORIGIN}/auth/signed-out`);
    expect((await go(PATH, { cookie: old })).status).toBe(403);

    const back = await go("/auth/signed-out", { cookie: cookies(res) });
    expect(back.status).toBe(302);
    const login = await go(back.headers.get("location")!);
    const to = new URL(login.headers.get("location")!);
    expect(to.searchParams.get("max_age")).toBe("0");

    workosUser("user_bob", "bob@example.com");
    const done = await go(`/auth/callback?code=c1&state=${to.searchParams.get("state")}`, { cookie: cookies(login) });
    expect(done.headers.get("location")).toBe(PATH);
    expect(done.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^__Host-switch=;.*Max-Age=0/));
    expect(await (await go(PATH, { cookie: sessionCookie(done) })).text()).toContain("bob@example.com");
  });

  // Clicking "Continue" while the sign-in page loads signs out at WorkOS again, and comes back here again.
  it("still goes on to sign in if WorkOS returns twice", async () => {
    const res = await go(SWITCH, { cookie: sessionCookie(await signIn()), origin: ORIGIN }, "POST");
    const first = await go("/auth/signed-out", { cookie: cookies(res) });
    expect(first.headers.getSetCookie()).toEqual([]);
    const second = await go("/auth/signed-out", { cookie: cookies(res) });
    expect(second.status).toBe(302);
    expect(second.headers.get("location")).toBe(first.headers.get("location"));
  });

  it("still asks for a sign-in if our session is already gone", async () => {
    const res = await go(SWITCH, { origin: ORIGIN }, "POST");
    expect(res.headers.get("refresh")).toBe(`0; url=${ORIGIN}/auth/signed-out`);
    const back = await go("/auth/signed-out", { cookie: cookies(res) });
    expect(new URL(back.headers.get("location")!, ORIGIN).searchParams.has("switch")).toBe(true);
  });

  it("is refused from another site, as a link, or with an outside return address", async () => {
    const cookie = sessionCookie(await signIn());
    expect((await go(SWITCH, { cookie, origin: "https://evil.example" }, "POST")).status).toBe(403);
    expect((await go(SWITCH, { cookie })).status).toBe(404);
    expect((await go("/auth/switch?return_to=//evil.example", { cookie, origin: ORIGIN }, "POST")).status).toBe(400);
    expect((await go(PATH, { cookie })).status).toBe(404);
    expect((await go("/auth/signed-out", { cookie: "__Host-switch=//evil.example" })).status).toBe(200);
  });

  it("is forgotten by a plain sign-out", async () => {
    const res = await go("/auth/logout", { cookie: sessionCookie(await signIn()), origin: ORIGIN }, "POST");
    expect(res.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^__Host-switch=;.*Max-Age=0/));
  });
});
