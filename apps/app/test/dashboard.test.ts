import { randomId } from "@postcard/shared";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { publish } from "../src/publish";
import { grant, newUser, owner, signedIn } from "./users";

const ORIGIN = "https://usepostcard.app";

async function create(title: string, user = owner) {
  const files = [{ path: "index.html", content: "hi", contentType: "text/html" }];
  const result = await publish(env, user, { title, format: "html", files });
  if (!result.ok) throw new Error(result.error);
  return result.artifactId;
}

const view = async (headers: Record<string, string>, query = "") => {
  const res = await exports.default.fetch(`${ORIGIN}/dashboard${query}`, { headers, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), csp: res.headers.get("content-security-policy"), html: await res.text() };
};

async function remove(id: string, headers: Record<string, string>) {
  const res = await exports.default.fetch(`${ORIGIN}/dashboard`, {
    method: "POST",
    headers: { origin: ORIGIN, ...headers },
    body: new URLSearchParams({ delete: id }),
  });
  return { status: res.status, note: ((await res.json()) as { note: string }).note };
}

const deletedAt = (id: string) => env.DB.prepare("SELECT deleted_at FROM artifacts WHERE id = ?").bind(id).first("deleted_at");

describe("the dashboard", () => {
  it("sends signed-out visitors to sign in and back", async () => {
    const res = await view({});
    expect(res.status).toBe(302);
    expect(res.location).toBe("/auth/login?return_to=%2Fdashboard");
  });

  it("lists only the person's own artifacts, escaped, with a script allowed by its hash", async () => {
    const mine = await create(`<b>Mine ${randomId()}</b>`);
    const friend = await newUser({ canCreate: true });
    const theirs = await create(`Theirs ${randomId()}`, friend);
    const { status, html, csp } = await view(await signedIn(owner));
    expect(status).toBe(200);
    expect(html).toContain(`href="/a/${mine}"`);
    expect(html).toContain("&lt;b&gt;Mine");
    expect(html).not.toContain("<b>Mine");
    expect(html).toMatch(/<span class="vis">.*?Private<\/span>/);
    expect(html).not.toContain(theirs);
    expect(csp).toMatch(/script-src 'sha256-[\w+/=]+'/);
    expect(csp).toContain("connect-src 'self'");
  });

  it("says so when there is nothing", async () => {
    const { html } = await view(await signedIn(await newUser()));
    expect(html).toMatch(/<p class="empty">Nothing here yet/);
  });

  it("pages through older artifacts, and refuses a bad cursor", async () => {
    const user = await newUser({ canCreate: true });
    // Written directly, because publishing 51 would pass the daily limit.
    await env.DB.batch(
      Array.from({ length: 51 }, (_, i) =>
        env.DB.prepare(
          "INSERT INTO artifacts (id, content_id, workspace_id, created_by, title, format, current_version_id, created_at) VALUES (?, ?, ?, ?, ?, 'html', ?, ?)",
        ).bind(randomId(), randomId(), user.workspaceId, user.id, `A${i}`, randomId(), i + 1),
      ),
    );
    const headers = await signedIn(user);
    const first = await view(headers);
    const next = /href="\/dashboard\?after=([^"]+)"/.exec(first.html)?.[1];
    expect(next).toBeDefined();
    const second = await view(headers, `?after=${next}`);
    expect(second.html.match(/class="row"/g)).toHaveLength(1);
    expect(second.html).toContain(">A0</a>");
    expect(second.html).not.toContain("?after=");
    expect((await view(headers, "?after=nope")).status).toBe(400);
  });

  it("filters by who can open them, and counts each", async () => {
    const user = await newUser({ canCreate: true });
    const shown = await create("Shown", user);
    const hidden = await create("Hidden", user);
    await env.DB.prepare("UPDATE artifacts SET visibility = 'public' WHERE id = ?").bind(shown).run();
    const headers = await signedIn(user);
    const all = await view(headers);
    expect(all.html).toMatch(/data-count="all">.*?<span>2<\/span>/);
    expect(all.html).toMatch(/data-count="public">.*?<span>1<\/span>/);
    const filtered = await view(headers, "?show=public");
    expect(filtered.html).toContain(shown);
    expect(filtered.html).not.toContain(`data-id="${hidden}"`);
    expect(filtered.html).toMatch(/href="\/dashboard\?show=public" aria-current="page"/);
    expect((await view(headers, "?show=unlisted")).html).toMatch(/<p class="empty">Nothing here.<\/p>/);
  });

  it("shows the newest one's details, or the one asked for", async () => {
    const user = await newUser({ canCreate: true });
    const older = await create("Older one", user);
    await env.DB.prepare("UPDATE artifacts SET created_at = 1 WHERE id = ?").bind(older).run();
    await env.DB.prepare("UPDATE versions SET created_at = 1 WHERE artifact_id = ?").bind(older).run();
    await create("Newer one", user);
    const headers = await signedIn(user);
    expect((await view(headers)).html).toContain("<h2>Newer one</h2>");
    expect((await view(headers, `?id=${older}`)).html).toContain("<h2>Older one</h2>");
  });

  it("gives the details of one artifact to its creator only", async () => {
    const id = await create("Details");
    const details = async (headers: Record<string, string>) => {
      const res = await exports.default.fetch(`${ORIGIN}/dashboard/${id}`, { headers });
      return { status: res.status, body: (await res.json()) as Record<string, string> & { counts: Record<string, number> } };
    };
    const mine = await details(await signedIn(owner));
    expect(mine.status).toBe(200);
    expect(mine.body.inspector).toContain("<h2>Details</h2>");
    expect(mine.body.inspector).toContain("v1");
    expect(mine.body.share).toContain('name="visibility"');
    expect(mine.body.row).toContain(`data-id="${id}"`);
    expect(mine.body.inspector).toMatch(/<div class="preview"><iframe src="https:\/\/[a-z0-9-]+\.pointer\.ink\/t\/[^"]+" sandbox="allow-scripts/);
    expect(mine.body.inspector).toContain('tabindex="-1" aria-hidden="true"');
    expect(mine.body.counts.all).toBeGreaterThan(0);
    const without = await exports.default.fetch(`${ORIGIN}/dashboard/${id}?preview=0`, { headers: await signedIn(owner) });
    expect(((await without.json()) as { inspector: string }).inspector).not.toContain("<iframe");
    await env.DB.prepare("UPDATE artifacts SET taken_down_at = 1 WHERE id = ?").bind(id).run();
    expect((await details(await signedIn(owner))).body.inspector).not.toContain("<iframe");
    expect((await details(await signedIn(await newUser()))).status).toBe(404);
    expect((await details({})).status).toBe(403);
  });

  it("deletes the person's own artifact", async () => {
    const id = await create("Gone soon");
    expect(await remove(id, await signedIn(owner))).toEqual({ status: 200, note: "Deleted Gone soon" });
    expect(await deletedAt(id)).not.toBeNull();
    expect((await view(await signedIn(owner))).html).not.toContain(id);
  });

  it("deletes nothing for anyone else, signed out, or from another site", async () => {
    const id = await create("Stays");
    const stranger = await signedIn(await newUser());
    expect((await remove(id, stranger)).status).toBe(404);
    expect((await remove(id, {})).status).toBe(403);
    const res = await exports.default.fetch(`${ORIGIN}/dashboard`, {
      method: "POST",
      headers: { origin: "https://humble-dolphin.pointer.ink", ...(await signedIn(owner)) },
      body: new URLSearchParams({ delete: id }),
    });
    expect(res.status).toBe(403);
    expect(await deletedAt(id)).toBeNull();
  });

  it("links the artifact page's logo to the dashboard for creators", async () => {
    const id = await create("Logo");
    const page = async (headers: Record<string, string>) =>
      (await exports.default.fetch(`${ORIGIN}/a/${id}`, { headers })).text();
    expect(await page(await signedIn(owner))).toContain('class="logo" href="/dashboard"');
    await env.DB.prepare("UPDATE artifacts SET visibility = 'public' WHERE id = ?").bind(id).run();
    expect(await page({})).toContain('class="logo" href="/"');
    expect(await page(await signedIn(await newUser()))).toContain('class="logo" href="/"');
  });

  it("lists what others shared with the person, with no share or delete", async () => {
    const friend = await newUser({ canCreate: true });
    const me = await newUser();
    const viewed = await create(`Viewed ${randomId()}`, friend);
    const edited = await create(`Edited ${randomId()}`, friend);
    const hidden = await create(`Hidden ${randomId()}`, friend);
    await grant(viewed, me);
    await grant(edited, me, "editor");
    // A second grant to the same account, under another address: listed once, as the stronger role.
    await env.DB.prepare("INSERT INTO grants (artifact_id, email, user_id, created_at, role) VALUES (?, ?, ?, 0, 'viewer')")
      .bind(edited, `other-${me.id}@example.com`, me.id)
      .run();
    await grant(hidden, me);
    await env.DB.prepare("UPDATE artifacts SET taken_down_at = 1 WHERE id = ?").bind(hidden).run();
    const headers = await signedIn(me);

    const all = await view(headers);
    expect(all.html).toContain('data-count="shared">');
    expect(all.html).toMatch(/Shared with me<span>2<\/span>/);
    expect(all.html).not.toContain(viewed);

    const { html } = await view(headers, "?show=shared");
    expect(html).toContain(`href="/a/${viewed}"`);
    expect(html).toContain(`href="/a/${edited}"`);
    expect(html).not.toContain(hidden);
    expect(html).toMatch(/Editor<\/span>/);
    expect(html.split(`data-id="${edited}"`).length).toBe(2);
    expect(html).toMatch(/Viewer<\/span>/);
    expect(html).not.toContain('class="icon delete"');
    expect(html).not.toContain('popovertarget="share"');
    expect(html).toContain(`${friend.id}@example.com`);

    const res = await exports.default.fetch(`${ORIGIN}/dashboard/${viewed}`, { headers });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { inspector: string; share: string };
    expect(body.share).toBe("");
    expect(body.inspector).toContain("Viewer");
    expect(body.inspector).not.toContain("delete");
    expect((await remove(viewed, headers)).status).toBe(404);
    expect(await deletedAt(viewed)).toBeNull();
    expect((await exports.default.fetch(`${ORIGIN}/dashboard/${hidden}`, { headers })).status).toBe(404);
  });

  it("says so when nothing is shared", async () => {
    const { html } = await view(await signedIn(await newUser()), "?show=shared");
    expect(html).toContain("Nothing shared with you yet.");
    expect(html).toContain("<h1>Shared with me</h1>");
  });
});
