/** The closed beta: invites, limits, reports, takedowns and cleanup. */
import {
  deletedKey,
  MAX_OPEN_REPORTS_PER_ARTIFACT,
  MAX_REPORT_LENGTH,
  MAX_STORED_BYTES,
  MAX_VERSIONS_PER_DAY_OVERALL,
  PURGE_AFTER_DAYS,
  randomId,
} from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS } from "../src/day";
import { deleteArtifact } from "../src/delete";
import { invite, listInvites, uninvite } from "../src/invites";
import { listArtifacts, openVersion } from "../src/library";
import { handleAuthRoute } from "../src/login";
import { authenticate } from "../src/mcp-login";
import { authorize, type Visibility } from "../src/permissions";
import { publish } from "../src/publish";
import { purgeDeleted } from "../src/purge";
import { findUsage } from "../src/quota";
import { handleReportRoute } from "../src/report-page";
import { dismissReports, listReports, report, restore, takeDown } from "../src/reports";
import { share } from "../src/sharing";
import { findWorkosUser, signInUser, type User } from "../src/users";
import { rollback } from "../src/versions";
import { setVisibility } from "../src/visibility";
import { connect, ownerAuth } from "./mcp-client";
import { grant, newUser, owner, signedIn } from "./users";

const ORIGIN = "https://usepostcard.app";
const page = (content = "<h1>hi</h1>") => ({ path: "index.html", content, contentType: "text/html" });

async function create(user: User = owner, visibility: Visibility = "public", title = "My page") {
  const made = await publish(env, user, { title, format: "html", files: [page()] });
  if (!made.ok) throw new Error(JSON.stringify(made));
  if (visibility !== "private") await env.DB.prepare("UPDATE artifacts SET visibility = ? WHERE id = ?").bind(visibility, made.artifactId).run();
  return { id: made.artifactId, contentId: made.contentId, version: made.versionId };
}
const creator = () => newUser({ canCreate: true });

const send = vi.fn(async (_message: { to: string; subject: string; text: string }) => ({ messageId: "x" }));
/** The real send_email binding needs a verified address. */
const mailEnv = { ...env, EMAIL: { send } } as unknown as Env;
const refusing = { limit: async () => ({ success: false }) };

beforeEach(() => send.mockClear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("invites", () => {
  it("let a new person create from their first sign-in, and are then used up", async () => {
    expect(await invite(env.DB, owner, " Ada@Example.com ")).toEqual({ ok: true, email: "ada@example.com", hasAccount: false });
    expect(await invite(env.DB, owner, "ada@example.com")).toMatchObject({ ok: true, hasAccount: false });
    const before = await listInvites(env.DB, owner);
    expect(before.ok && before.waiting.map((w) => w.email)).toEqual(["ada@example.com"]);

    const ada = await signInUser(env.DB, "user_ada", "Ada@example.com");
    expect(ada).toMatchObject({ canCreate: true, isAdmin: false });
    const after = await listInvites(env.DB, owner);
    expect(after.ok && after.waiting).toEqual([]);
    expect(after.ok && after.creators.map((c) => c.email)).toContain("ada@example.com");
    // Signing in again changes nothing.
    expect(await signInUser(env.DB, "user_ada", "ada@example.com")).toEqual(ada);
  });

  it("don't let in anyone else", async () => {
    expect((await signInUser(env.DB, "user_eve", "eve@example.com")).canCreate).toBe(false);
  });

  it("aren't needed for new accounts while sign-ups are open, and uninvite still sticks", async () => {
    const bo = await signInUser(env.DB, "user_bo", "bo@example.com", true);
    expect(bo.canCreate).toBe(true);
    expect(await uninvite(env.DB, owner, "bo@example.com")).toMatchObject({ changed: "account" });
    expect((await signInUser(env.DB, "user_bo", "bo@example.com", true)).canCreate).toBe(false);
  });

  it("work at once for an account, and can be taken back", async () => {
    const user = await newUser();
    const email = `${user.id}@example.com`;
    const now = async () => (await findWorkosUser(env.DB, `user_${user.id}`))!;
    expect(await invite(env.DB, owner, email)).toMatchObject({ hasAccount: true });
    const invited = await now();
    expect(invited.canCreate).toBe(true);
    const made = await create(invited);

    expect(await uninvite(env.DB, owner, email)).toMatchObject({ changed: "account" });
    expect(await uninvite(env.DB, owner, email)).toMatchObject({ changed: "nothing" });
    const edit = { artifactId: made.id, baseVersionId: made.version, files: [page("v2")] };
    expect(await publish(env, await now(), edit)).toEqual({ ok: false, error: "cannot-create" });
    expect((await openVersion(env, await now(), made.id)).ok).toBe(true);
    expect(await deleteArtifact(env, await now(), made.id)).toMatchObject({ ok: true });
  });

  it("can be taken back before they are used", async () => {
    await invite(env.DB, owner, "late@example.com");
    expect(await uninvite(env.DB, owner, "late@example.com")).toMatchObject({ changed: "invite" });
    expect((await signInUser(env.DB, "user_late", "late@example.com")).canCreate).toBe(false);
  });

  it("refuse bad addresses, the admin's own account, and everyone but the admin", async () => {
    expect(await invite(env.DB, owner, "ada")).toEqual({ ok: false, error: "bad-email" });
    await signInUser(env.DB, "user_owner", "owner@example.com");
    expect(await uninvite(env.DB, owner, "owner@example.com")).toEqual({ ok: false, error: "is-admin" });
    expect((await findWorkosUser(env.DB, "user_owner"))!.canCreate).toBe(true);

    const user = await creator();
    const { id } = await create();
    const refused = { ok: false, error: "not-admin" };
    expect(await invite(env.DB, user, "x@example.com")).toEqual(refused);
    expect(await uninvite(env.DB, user, "x@example.com")).toEqual(refused);
    expect(await listInvites(env.DB, user)).toEqual(refused);
    expect(await listReports(env.DB, user)).toEqual(refused);
    expect(await takeDown(env, user, id, "x")).toEqual(refused);
    expect(await restore(env, user, id)).toEqual(refused);
    expect(await dismissReports(env.DB, user, id)).toEqual(refused);
  });
});

describe("limits", () => {
  it("count the stored bytes of an account, until deleted artifacts are erased", async () => {
    const user = await creator();
    const { id } = await create(user);
    const used = await env.DB.prepare("SELECT bytes FROM versions WHERE artifact_id = ?").bind(id).first<{ bytes: number }>();
    expect(used!.bytes).toBeGreaterThan(0);

    await env.DB.prepare("UPDATE versions SET bytes = ? WHERE artifact_id = ?").bind(MAX_STORED_BYTES, id).run();
    await env.DB.prepare("UPDATE artifacts SET deleted_at = 1 WHERE id = ?").bind(id).run();
    const input = { title: "T", format: "html", files: [page()] };
    expect(await publish(env, user, input)).toMatchObject({ ok: false, error: "storage-limit", storedBytes: MAX_STORED_BYTES });
    expect(await findUsage(env.DB, user)).toMatchObject({ versions_today: 1, stored_mb: 500 });
    // Other accounts have their own.
    expect(await publish(env, await creator(), input)).toMatchObject({ ok: true });

    await env.DB.prepare("UPDATE artifacts SET purged_at = 1 WHERE id = ?").bind(id).run();
    expect(await publish(env, user, input)).toMatchObject({ ok: true });
  });

  it("stop all accounts together", async () => {
    const day = Date.UTC(2032, 0, 1);
    vi.useFakeTimers({ toFake: ["Date"], now: day });
    const { id } = await create();
    await env.DB.batch(
      Array.from({ length: MAX_VERSIONS_PER_DAY_OVERALL }, (_, i) =>
        env.DB.prepare("INSERT INTO versions (id, artifact_id, number, created_by, created_at) VALUES (?, ?, ?, 'x', ?)")
          .bind(randomId(), id, 100 + i, day),
      ),
    );
    expect(await publish(env, await creator(), { title: "T", format: "html", files: [page()] })).toEqual({
      ok: false, error: "daily-limit", scope: "everyone", resetsAt: day + DAY_MS,
    });
    // They are in the future, so the other tests would count them.
    await env.DB.prepare("DELETE FROM versions WHERE created_at >= ?").bind(day).run();
  });

  it("answer 429 to too many MCP calls and sign-ins", async () => {
    const mcp = new Request(`${ORIGIN}/mcp`, { method: "POST", headers: await ownerAuth() });
    const res = (await authenticate(mcp, { ...env, MCP_LIMIT: refusing })) as Response;
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");

    const url = new URL(`${ORIGIN}/auth/login?return_to=/a/${randomId()}`);
    const login = (headers: HeadersInit) => handleAuthRoute(new Request(url, { headers }), url, { ...env, LOGIN_LIMIT: refusing });
    expect((await login({ "cf-connecting-ip": "192.0.2.1" })).status).toBe(429);
    expect((await login({})).status).toBe(302);
  });

  it("let calls through when the limiter fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { limit: async () => { throw new Error("down"); } };
    const mcp = new Request(`${ORIGIN}/mcp`, { method: "POST", headers: await ownerAuth() });
    expect(await authenticate(mcp, { ...env, MCP_LIMIT: broken })).toMatchObject({ id: owner.id });
  });
});

describe("the report page", () => {
  const open = async (id: string, user?: User) =>
    exports.default.fetch(`${ORIGIN}/report/${id}`, { headers: user ? await signedIn(user) : {} });
  const post = async (id: string, fields: Record<string, string>, { user, headers = {}, environment = mailEnv }: {
    user?: User; headers?: Record<string, string>; environment?: Env;
  } = {}) => {
    const body = new URLSearchParams(fields).toString();
    const url = new URL(`${ORIGIN}/report/${id}`);
    const request = new Request(url, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/x-www-form-urlencoded", "content-length": String(body.length),
        ...(user ? await signedIn(user) : {}), ...headers,
      },
    });
    return handleReportRoute(request, url, environment);
  };
  const reportsOf = async (id: string) =>
    (await env.DB.prepare("SELECT user_id, reason, details FROM reports WHERE artifact_id = ?").bind(id).all()).results;

  it("is linked from every page but your own", async () => {
    const { id } = await create();
    const link = `href="/report/${id}"`;
    const view = async (user?: User) =>
      (await exports.default.fetch(`${ORIGIN}/a/${id}`, { headers: user ? await signedIn(user) : {} })).text();
    expect(await view()).toContain(link);
    expect(await view(await newUser())).toContain(link);
    expect(await view(owner)).not.toContain(link);
  });

  it("shows a form with an escaped title, and says who sees the email address", async () => {
    const { id } = await create(owner, "public", "<b>x</b>");
    const html = await (await open(id)).text();
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain(`action="/report/${id}"`);
    const user = await newUser();
    expect(await (await open(id, user)).text()).toContain(`${user.id}@example.com`);
  });

  it("stores a report from a visitor or an account", async () => {
    const { id } = await create();
    expect((await post(id, { reason: "scam", details: "  It wants\r\nmy password " })).status).toBe(200);
    const user = await newUser();
    expect((await post(id, { reason: "other", details: "" }, { user })).status).toBe(200);
    expect(await reportsOf(id)).toEqual([
      { user_id: null, reason: "scam", details: "It wants\nmy password" },
      { user_id: user.id, reason: "other", details: null },
    ]);
  });

  it("answers the same for a private artifact as for a missing one", async () => {
    const { id } = await create(owner, "private");
    const stranger = await newUser();
    for (const user of [undefined, stranger]) {
      const [hidden, missing] = [await open(id, user), await open(randomId(), user)];
      expect(hidden.status).toBe(user ? 404 : 403);
      expect(missing.status).toBe(hidden.status);
      expect((await post(id, { reason: "scam" }, { user })).status).toBe(hidden.status);
    }
    expect(await reportsOf(id)).toEqual([]);
    await grant(id, stranger);
    expect((await open(id, stranger)).status).toBe(200);
  });

  it("refuses bad, long and too many reports, and other sites", async () => {
    const { id } = await create();
    expect((await post(id, {})).status).toBe(400);
    expect((await post(id, { reason: "toString" })).status).toBe(400);
    expect((await post(id, { reason: "scam", details: "x".repeat(MAX_REPORT_LENGTH + 1) })).status).toBe(413);
    expect((await post(id, { reason: "scam" }, { headers: { "content-length": "99999" } })).status).toBe(413);
    const limited = { environment: { ...mailEnv, REPORT_LIMIT: refusing } as Env, headers: { "cf-connecting-ip": "192.0.2.1" } };
    expect((await post(id, { reason: "scam" }, limited)).status).toBe(429);
    const other = await exports.default.fetch(`${ORIGIN}/report/${id}`, {
      method: "POST", body: "reason=scam", headers: { origin: "https://evil.example" },
    });
    expect(other.status).toBe(403);
    expect((await exports.default.fetch(`${ORIGIN}/report/${id}`, { method: "PUT", headers: { origin: ORIGIN } })).status).toBe(405);
    expect(await reportsOf(id)).toEqual([]);
  });

  it("emails the admin once per artifact, without anything a stranger wrote", async () => {
    await signInUser(env.DB, "user_owner", "owner@example.com");
    const { id } = await create(await creator(), "public", "Buy now");
    await post(id, { reason: "scam", details: "click here" });
    await post(id, { reason: "scam", details: "click here" });
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0]![0];
    expect(mail.to).toBe("owner@example.com");
    expect(mail.text).toContain(`${ORIGIN}/a/${id}`);
    expect(JSON.stringify(mail)).not.toMatch(/Buy now|click here/);

    // After the admin has dealt with it, a new report is news again.
    expect(await dismissReports(env.DB, owner, id)).toEqual({ ok: true, dismissed: 2 });
    await post(id, { reason: "scam" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("keeps the report when the email fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockRejectedValueOnce(new Error("not verified"));
    const { id } = await create();
    expect((await post(id, { reason: "scam" })).status).toBe(200);
    expect(await reportsOf(id)).toHaveLength(1);
  });

  it("stops storing reports when an artifact has many", async () => {
    const { id } = await create();
    for (let i = 0; i < MAX_OPEN_REPORTS_PER_ARTIFACT + 2; i++) {
      expect(await report(mailEnv, null, id, "scam", "")).toEqual({ ok: true });
    }
    expect(await reportsOf(id)).toHaveLength(MAX_OPEN_REPORTS_PER_ARTIFACT);
  });
});

describe("a takedown", () => {
  it("stops everything but deleting, for the creator too, and closes the reports", async () => {
    const user = await creator();
    const { id, contentId, version } = await create(user);
    await report(mailEnv, null, id, "scam", "");
    expect(await takeDown(env, owner, id, " It asks for passwords. ")).toEqual({ ok: true, title: "My page" });
    expect(await env.FILES.head(deletedKey(contentId))).not.toBeNull();
    const listed = await listReports(env.DB, owner);
    expect(listed.ok && listed.reports.some((r) => r.artifactId === id)).toBe(false);
    expect(listed.ok && listed.takenDown.find((t) => t.artifactId === id)?.reason).toBe("It asks for passwords.");

    const refused = { ok: false, error: "taken-down", reason: "It asks for passwords." };
    expect(await openVersion(env, user, id)).toEqual(refused);
    expect(await publish(env, user, { artifactId: id, baseVersionId: version, files: [page("v2")] })).toEqual(refused);
    expect(await rollback(env.DB, user, id, version, version)).toEqual(refused);
    expect(await share(env.DB, user, id, "x@example.com")).toEqual(refused);
    expect(await setVisibility(env.DB, user, id, "private")).toEqual(refused);
    expect(await authorize(env.DB, null, "view", id)).toEqual({ ok: false, error: "taken-down" });
    const { artifacts } = (await listArtifacts(env.DB, user))!;
    expect(artifacts.find((a) => a.id === id)?.takedownReason).toBe("It asks for passwords.");
    expect(await deleteArtifact(env, user, id)).toMatchObject({ ok: true });
  });

  it("is explained on the page, with the reason only for the creator", async () => {
    const user = await creator();
    const { id } = await create(user);
    await takeDown(env, owner, id, "It's <b>phishy</b>");
    for (const path of [`/a/${id}`, `/report/${id}`]) {
      const visitor = await exports.default.fetch(ORIGIN + path);
      expect(visitor.status).toBe(410);
      expect(await visitor.text()).not.toContain("phishy");
      const mine = await exports.default.fetch(ORIGIN + path, { headers: await signedIn(user) });
      expect(mine.status).toBe(410);
      expect(await mine.text()).toContain("It&#39;s &lt;b&gt;phishy&lt;/b&gt;");
    }
  });

  it("of a private artifact isn't told to strangers", async () => {
    const { id } = await create(await creator(), "private");
    await takeDown(env, owner, id, "x");
    expect(await authorize(env.DB, await newUser(), "view", id)).toEqual({ ok: false, error: "no-artifact" });
    expect((await exports.default.fetch(`${ORIGIN}/a/${id}`)).status).toBe(403);
  });

  it("can be undone, unless the creator deleted the artifact", async () => {
    const user = await creator();
    const { id, contentId } = await create(user);
    await takeDown(env, owner, id, "x");
    expect(await restore(env, owner, id)).toEqual({ ok: true, title: "My page", isDeleted: false });
    expect(await env.FILES.head(deletedKey(contentId))).toBeNull();
    expect((await authorize(env.DB, null, "view", id)).ok).toBe(true);

    await takeDown(env, owner, id, "x");
    await deleteArtifact(env, user, id);
    expect(await restore(env, owner, id)).toMatchObject({ isDeleted: true });
    expect(await env.FILES.head(deletedKey(contentId))).not.toBeNull();
    expect(await openVersion(env, user, id)).toEqual({ ok: false, error: "no-artifact" });
  });

  it("needs a reason and an artifact", async () => {
    const { id } = await create();
    expect(await takeDown(env, owner, id, "  ")).toEqual({ ok: false, error: "bad-reason" });
    expect(await takeDown(env, owner, randomId(), "x")).toEqual({ ok: false, error: "no-artifact" });
    expect(await restore(env, owner, "nope")).toEqual({ ok: false, error: "no-artifact" });
  });
});

describe("the admin's tools", () => {
  it("invite, take down and restore over MCP", async () => {
    const client = await connect();
    const call = async (name: string, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
      return result.structuredContent as Record<string, any>;
    };
    expect(await call("whoami")).toMatchObject({ is_admin: true });
    const invited = await call("invite", { email: "new@example.com" });
    expect(invited).toMatchObject({ status: "waiting" });
    expect(invited.instructions).toContain(`${ORIGIN}/mcp`);
    expect((await call("list_invites")).waiting).toContainEqual(expect.objectContaining({ email: "new@example.com" }));
    expect((await call("uninvite", { email: "new@example.com" })).note).toContain("invite");

    const user = await creator();
    const { id } = await create(user);
    await report(mailEnv, user, id, "copyright", "My photo");
    const { reports } = await call("list_reports");
    expect(reports).toContainEqual(expect.objectContaining({
      id, details: "My photo", reported_by: `${user.id}@example.com`, created_by: `${user.id}@example.com`,
    }));
    expect(await call("take_down", { id: `${ORIGIN}/a/${id}`, reason: "Copied photo" })).toMatchObject({ id, taken_down: true });
    const read = await client.callTool({ name: "read", arguments: { id } });
    expect(JSON.stringify(read.content)).toContain("took this artifact down");
    expect((await call("restore", { id })).note).toContain("online again");
    await report(mailEnv, null, id, "scam", "");
    expect(await call("dismiss_reports", { id })).toEqual({ id, dismissed: 1 });
  });
});

describe("cleanup", () => {
  const later = () => Date.now() + PURGE_AFTER_DAYS * DAY_MS + 1000;
  const keys = async (contentId: string) => (await env.FILES.list({ prefix: `c/${contentId}` })).objects.map((o) => o.key);

  it("erases the files of artifacts deleted 30 days ago, and nothing else", async () => {
    const [gone, kept, down] = [await create(), await create(), await create()];
    // Its name starts with the name of the one that is erased.
    const neighbour = await create();
    await env.FILES.put(`c/${gone.contentId}-2/blobs/x`, "x");
    await deleteArtifact(env, owner, gone.id);
    await takeDown(env, owner, down.id, "x");
    await deleteArtifact(env, owner, down.id);
    const before = await Promise.all([kept, down, neighbour].map((a) => keys(a.contentId)));

    expect(await purgeDeleted(env, Date.now() + (PURGE_AFTER_DAYS - 1) * DAY_MS)).toBe(0);
    expect((await keys(gone.contentId)).length).toBeGreaterThan(1);
    // Others in this file were deleted too.
    expect(await purgeDeleted(env, later())).toBeGreaterThan(0);
    expect(await keys(gone.contentId)).toEqual([`c/${gone.contentId}-2/blobs/x`]);
    expect(await Promise.all([kept, down, neighbour].map((a) => keys(a.contentId)))).toEqual(before);
    expect(await env.DB.prepare("SELECT purged_at IS NOT NULL AS purged FROM artifacts WHERE id = ?").bind(gone.id).first()).toEqual({ purged: 1 });
    expect(await purgeDeleted(env, later())).toBe(0);
  });

  it("tries again after a failure, and goes on with the others", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const [bad, good] = [await create(), await create()];
    await deleteArtifact(env, owner, bad.id);
    await deleteArtifact(env, owner, good.id);
    const FILES = {
      list: (options: R2ListOptions) => {
        if (options.prefix!.includes(bad.contentId)) throw new Error("down");
        return env.FILES.list(options);
      },
      delete: (names: string[]) => env.FILES.delete(names),
    } as unknown as R2Bucket;
    await expect(purgeDeleted({ DB: env.DB, FILES }, later())).rejects.toThrow("1 artifacts");
    const purged = async (id: string) =>
      (await env.DB.prepare("SELECT purged_at FROM artifacts WHERE id = ?").bind(id).first<{ purged_at: number | null }>())!.purged_at;
    expect(await purged(good.id)).not.toBeNull();
    expect(await purged(bad.id)).toBeNull();
    expect(await purgeDeleted(env, later())).toBe(1);
  });
});
