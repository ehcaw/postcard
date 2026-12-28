/**
 * The page for reporting an artifact, /report/<artifact id> (DESIGN.md, "Reports and takedowns").
 * Anyone who can open the artifact can report it, also without signing in.
 */
import { MAX_REPORT_LENGTH } from "@postcard/shared";
import { escapeHtml, message, page } from "./page";
import { authorize } from "./permissions";
import { isLimited, visitorIp } from "./rate-limit";
import { isReportReason, report, REPORT_REASONS } from "./reports";
import { findSession } from "./sessions";
import { refusedPage } from "./wrapper";

const PREFIX = "/report/";
export const reportPath = (artifactId: string) => PREFIX + artifactId;

/** Room for the longest text when every character is escaped. */
const MAX_BODY_BYTES = 16 * 1024;

/** Handles everything under /report/. The caller has checked the Origin of a POST. */
export async function handleReportRoute(request: Request, url: URL, env: Env): Promise<Response> {
  try {
    const sending = request.method === "POST";
    if (!sending && request.method !== "GET" && request.method !== "HEAD") {
      const res = message(env, 405, "Method not allowed", "Open this page in a browser.");
      res.headers.set("allow", "GET, HEAD, POST");
      return res;
    }

    const id = url.pathname.slice(PREFIX.length).replace(/\/$/, "");
    const session = await findSession(env.DB, request);
    const user = session?.user ?? null;
    if (!sending) {
      const found = await authorize(env.DB, user, "view", id);
      if (!found.ok || !found.artifact.liveVersionId) return refusedPage(env, url.pathname, session?.email, found);
      return form(env, id, found.artifact.title, session?.email);
    }

    if (await isLimited(env.REPORT_LIMIT, visitorIp(request))) {
      return message(env, 429, "Too many reports", "Your report wasn't sent. Wait a minute, then try again.");
    }
    // Checked before the body is read. Browsers always send the length of a form.
    const length = request.headers.get("content-length");
    if (length === null || Number(length) > MAX_BODY_BYTES) return tooLong(env);
    const fields = new URLSearchParams(await request.text());
    const reason = fields.get("reason");
    if (!isReportReason(reason)) return message(env, 400, "Report not sent", "Go back, and choose what is wrong.");

    // A textarea sends each line break as two characters, but its limit counts one.
    const details = (fields.get("details") ?? "").replaceAll("\r\n", "\n");
    const result = await report(env, user, id, reason, details);
    if (result.ok) {
      return message(env, 200, "Report sent", "Thank you. Postcard's owner will look at it.");
    }
    switch (result.error) {
      case "too-long":
        return tooLong(env);
      case "too-many":
        return message(env, 429, "Too many reports today", "Your report wasn't sent. Try again tomorrow.");
      default:
        return refusedPage(env, url.pathname, session?.email, result);
    }
  } catch (err) {
    console.error("report page failed", err);
    return message(env, 503, "Something went wrong", "Your report may not have been sent. Try again in a moment.");
  }
}

const tooLong = (env: Env) =>
  message(env, 413, "Report not sent", `Go back, and use at most ${MAX_REPORT_LENGTH} characters.`);

function form(env: Env, id: string, title: string, email: string | undefined): Response {
  const reasons = Object.entries(REPORT_REASONS).map(
    ([value, label]) => `<label><input type="radio" name="reason" value="${value}" required> ${escapeHtml(label)}</label>`,
  );
  const who = email
    ? `Postcard's owner will see your report and your email address, ${email}. The person who made the page won't.`
    : "Postcard's owner will see your report. The person who made the page won't.";
  return page(
    env,
    200,
    "Report this page",
    `<main><h1>Report this page</h1><p>“${escapeHtml(title)}”</p>
<form class="report" method="post" action="${escapeHtml(reportPath(id))}">
<fieldset><legend>What is wrong with it?</legend>
${reasons.join("\n")}</fieldset>
<label for="details">Details (optional)</label>
<textarea id="details" name="details" rows="4" maxlength="${MAX_REPORT_LENGTH}"></textarea>
<p>${escapeHtml(who)}</p>
<div class="s-row"><button class="s-btn">Send report</button><a class="s-btn-ghost" href="/a/${escapeHtml(id)}">Cancel</a></div>
</form></main>`,
  );
}
