/**
 * The Share popover in the header of /a/<id>, for the artifact's creator (DESIGN.md, "Share popover").
 *
 * Its forms go to /share/<id>, sent by theme/share.js so that the artifact doesn't reload. Only a web
 * session counts there, never an MCP token, so the Save button can stand in for the page at /confirm/.
 */
import { json } from "@postcard/shared";
import { announce } from "./announce";
import { shareUrl } from "./library";
import { escapeHtml } from "./page";
import { authorize, ROLES, VISIBILITIES, type Role, type Visibility } from "./permissions";
import { findSession } from "./sessions";
import { listGrants, revoke, setRole, share, type Grant } from "./sharing";
import { confirmRequest, setVisibility } from "./visibility";

const PREFIX = "/share/";
const MAX_BODY_BYTES = 4 * 1024;

export const SHARE_BUTTON = `<button type="button" class="share" popovertarget="share">Share</button>`;

const LABELS: Record<Visibility, string> = { private: "Private", unlisted: "Anyone with the link", public: "Public on the web" };
const ROLE_LABELS: Record<Role, string> = { viewer: "Can view", editor: "Can edit" };

/** theme/share.js sends a change of role as soon as it's made. */
const rolePicker = (role: Role, attributes: string) =>
  `<select name="role" ${attributes}>${ROLES.map(
    (value) => `<option value="${value}"${value === role ? " selected" : ""}>${ROLE_LABELS[value]}</option>`,
  ).join("")}</select>`;

/** The part that is replaced after each change. The dashboard shows it too. */
export function panel(id: string, visibility: Visibility, grants: Grant[]): string {
  const people = grants.map(({ email, role }) => {
    const text = escapeHtml(email);
    const picker = rolePicker(role, `data-email="${text}" aria-label="What ${text} can do"`);
    return `<li><span title="${text}">${text}</span> ${picker} <button name="remove" value="${text}" aria-label="Remove ${text}">Remove</button></li>`;
  });
  const choices = VISIBILITIES.map(
    (value) => `<label><input type="radio" name="visibility" value="${value}"${value === visibility ? " checked" : ""}> ${LABELS[value]}</label>`,
  );
  const action = `method="post" action="${escapeHtml(PREFIX + id)}"`;
  return `<form class="add" ${action}><input name="add" type="email" required autocomplete="off" aria-label="Email address" placeholder="Add by email">${rolePicker("viewer", 'aria-label="What they can do"')}<button>Add</button></form>
${people.length > 0 ? `<form ${action}><ul aria-label="Shared with">${people.join("\n")}</ul></form>` : ""}
<form ${action}><fieldset><legend>Who can open it</legend>
${choices.join("\n")}</fieldset>
<div class="end"><button type="button" class="copy" value="${escapeHtml(shareUrl(id))}">Copy link</button><button class="s-btn">Save</button></div></form>`;
}

/** The popover itself. The caller has checked that the visitor may share the artifact. */
export async function sharePopover(db: D1Database, id: string, visibility: Visibility): Promise<string> {
  return `<div id="share" popover tabindex="-1" role="dialog" aria-label="Share">
${panel(id, visibility, await listGrants(db, id))}</div>
<div id="toast" popover="manual" role="status"></div>`;
}

/** `note` is text for the toast. Without `html`, the popover keeps what it shows. */
const answer = (status: number, note: string, html?: string) =>
  json({ note, html }, { status, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } });

const GONE = "This page can't be shared from this account anymore. Reload it to see why.";

/** Handles everything under /share/. The caller has checked the Origin of a POST. */
export async function handleShareRoute(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    if (request.method !== "POST") {
      const res = answer(405, "Use the Share button on the artifact's page.");
      res.headers.set("allow", "POST");
      return res;
    }
    const session = await findSession(env.DB, request);
    if (!session) return answer(403, "You're signed out. Reload the page to sign in.");

    // Checked before the body is read. Browsers always send the length of a form.
    const length = request.headers.get("content-length");
    if (length === null || Number(length) > MAX_BODY_BYTES) return answer(413, "That is too long.");
    const fields = new URLSearchParams(await request.text());

    const { user } = session;
    const id = url.pathname.slice(PREFIX.length);
    const [add, remove, wanted] = [fields.get("add"), fields.get("remove"), fields.get("visibility")];
    const [person, role] = [fields.get("person"), ROLES.find((value) => value === fields.get("role"))];
    let note: string;

    if (person !== null) {
      if (!role) return answer(400, "Choose what they can do.");
      const result = await setRole(env.DB, user, id, person, role);
      if (!result.ok) {
        return result.error === "bad-email" ? answer(400, "That isn't an email address.") : answer(404, GONE);
      }
      // Their open pages check again, and lose the editor.
      if (result.changed && role === "viewer") await announce(env, id, "access");
      if (!result.sharedWith.includes(result.email)) note = `${result.email} was removed, so nothing changed`;
      else note = `${result.email} ${role === "editor" ? "can edit" : "can only view"} now`;
    } else if (add !== null || remove !== null) {
      // A missing role means view, but one that isn't a role is refused rather than read as view.
      if (add !== null && fields.has("role") && !role) return answer(400, "Choose what they can do.");
      const result = add !== null ? await share(env.DB, user, id, add, role ?? "viewer") : await revoke(env.DB, user, id, remove!);
      if (!result.ok) {
        return result.error === "bad-email" ? answer(400, "That isn't an email address.") : answer(404, GONE);
      }
      // Their open pages check again, and lose access, or the editor.
      const lostEdit = "lostEdit" in result && result.lostEdit;
      if (("removed" in result && result.removed) || lostEdit || ("moved" in result && result.moved)) await announce(env, id, "access");
      if (lostEdit) note = `${result.email} can only view now`;
      else if (add !== null) note = `Added ${result.email}. Send them the link`;
      else if (result.visibility === "private") note = `Removed ${result.email}`;
      else note = `Removed ${result.email}. Anyone with the link can still open it.`;
    } else {
      const visibility = VISIBILITIES.find((value) => value === wanted);
      if (!visibility) return answer(400, "Choose who can open it.");
      const result = await setVisibility(env.DB, user, id, visibility);
      if (!result.ok) return answer(404, GONE);
      if (result.visibility === "private" && result.changed) await announce(env, id, "access");
      // The person has just pressed the button, which is the click that a wider visibility needs.
      if (result.requestId !== null && !(await confirmRequest(env.DB, user, result.requestId))) {
        return answer(409, "Something else changed it at the same moment. Try again.");
      }
      note = "Saved";
    }

    // Read again, so the popover shows what is stored, including changes made over MCP.
    const found = await authorize(env.DB, user, "share", id);
    if (!found.ok) return answer(404, GONE);
    return answer(200, note, panel(id, found.artifact.visibility, await listGrants(env.DB, id)));
  } catch (err) {
    console.error("sharing from the page failed", err);
    return answer(503, "Something went wrong. Reload the page to check, then try again.");
  }
}
