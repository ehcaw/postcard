/**
 * Reports about artifacts, and what the admin does with them (DESIGN.md, "Reports and takedowns").
 *
 * The admin works through MCP. Being the admin gives no right to view private artifacts, so
 * for those there is only the title and what the report says.
 */
import {
  deletedKey,
  ID_PATTERN,
  MAX_OPEN_REPORTS_PER_ARTIFACT,
  MAX_REPORT_EMAILS_PER_DAY,
  MAX_REPORT_LENGTH,
  MAX_REPORTS_PER_DAY,
  MAX_TAKEDOWN_REASON_LENGTH,
  randomId,
} from "@postcard/shared";
import { startOfDay } from "./day";
import { shareUrl } from "./library";
import { authorize, type Refused, type Visibility } from "./permissions";
import type { Storage } from "./publish";
import type { User } from "./users";

/** The order is the one on the form. */
export const REPORT_REASONS = {
  scam: "It's a scam, or it asks for passwords or payments",
  impersonation: "It pretends to be another person or company",
  private: "It shows someone's private information",
  harmful: "It's abusive, dangerous or illegal",
  copyright: "It copies someone's work without permission",
  other: "Something else",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;
export const isReportReason = (text: string | null): text is ReportReason =>
  text !== null && Object.hasOwn(REPORT_REASONS, text);

const LIST_LIMIT = 50;
/** The domain must be set up for Email Routing. */
const SENDER = { name: "Postcard", email: "reports@usepostcard.app" };

// --- Reporting ---

export type ReportResult = { ok: true } | Refused | { ok: false; error: "too-long" | "too-many" };

/** Stores a report by anyone who can view the artifact. `user` is null for a signed-out visitor. */
export async function report(
  env: Env,
  user: User | null,
  artifactId: string,
  reason: ReportReason,
  text: string,
): Promise<ReportResult> {
  const found = await authorize(env.DB, user, "view", artifactId);
  if (!found.ok) return found;
  const details = text.trim() || null;
  if (details && details.length > MAX_REPORT_LENGTH) return { ok: false, error: "too-long" };

  const today = startOfDay();
  // The counts come after the insert in the same batch, so exactly one report is an artifact's first open one.
  const [inserted, counted] = await env.DB.batch([
    env.DB
      .prepare(
        `INSERT INTO reports (id, artifact_id, user_id, reason, details, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6
         WHERE (SELECT COUNT(*) FROM reports WHERE artifact_id = ?2 AND resolved_at IS NULL) < ?7
           AND (SELECT COUNT(*) FROM reports WHERE created_at >= ?8) < ?9`,
      )
      .bind(
        randomId(), artifactId, user?.id ?? null, reason, details, Date.now(),
        MAX_OPEN_REPORTS_PER_ARTIFACT, today, MAX_REPORTS_PER_DAY,
      ),
    env.DB
      .prepare(
        `SELECT (SELECT COUNT(*) FROM reports WHERE artifact_id = ?1 AND resolved_at IS NULL) AS open,
                (SELECT COUNT(DISTINCT artifact_id) FROM reports WHERE created_at >= ?2) AS artifactsToday`,
      )
      .bind(artifactId, today),
  ]);
  const { open, artifactsToday } = counted!.results[0] as { open: number; artifactsToday: number };
  if (inserted!.meta.changes === 0) {
    // With this many open reports, one more would tell the admin nothing new.
    return open >= MAX_OPEN_REPORTS_PER_ARTIFACT ? { ok: true } : { ok: false, error: "too-many" };
  }
  if (open === 1 && artifactsToday <= MAX_REPORT_EMAILS_PER_DAY) await emailAdmins(env, artifactId);
  return { ok: true };
}

/** Never throws: the report is stored, so list_reports shows it without the email. */
async function emailAdmins(env: Env, artifactId: string): Promise<void> {
  try {
    const { results } = await env.DB
      .prepare("SELECT email FROM users WHERE is_admin = 1 AND email IS NOT NULL")
      .all<{ email: string }>();
    for (const { email } of results) {
      await env.EMAIL.send({
        to: email,
        from: SENDER,
        subject: "Someone reported a Postcard artifact",
        // Nothing that a stranger wrote, neither the title nor the report, so it can't be used to send messages.
        text:
          `Someone reported this artifact:\n\n${shareUrl(artifactId)}\n\n` +
          "To see why, ask your agent to list the reports on Postcard. You can then take the artifact down, or dismiss the report. " +
          "There won't be another email about this artifact until you do.\n",
      });
    }
  } catch (err) {
    console.error("report email failed", err);
  }
}

// --- For the admin ---

type NotAdmin = { ok: false; error: "not-admin" };
type NoArtifact = { ok: false; error: "no-artifact" };
const notAdmin: NotAdmin = { ok: false, error: "not-admin" };
const noArtifact: NoArtifact = { ok: false, error: "no-artifact" };

export type OpenReport = {
  artifactId: string;
  title: string;
  visibility: Visibility;
  creatorEmail: string | null;
  deletedAt: number | null;
  reason: ReportReason;
  details: string | null;
  reporterEmail: string | null;
  createdAt: number;
};
export type TakenDown = { artifactId: string; title: string; reason: string | null; takenDownAt: number };

/** The oldest open reports, and the newest takedowns. `openCount` includes reports that didn't fit. */
export async function listReports(
  db: D1Database,
  admin: User,
): Promise<{ ok: true; reports: OpenReport[]; openCount: number; takenDown: TakenDown[] } | NotAdmin> {
  if (!admin.isAdmin) return notAdmin;
  const [reports, count, takenDown] = await db.batch([
    db
      .prepare(
        `SELECT artifacts.id AS artifactId, artifacts.title, artifacts.visibility, artifacts.deleted_at AS deletedAt,
                creators.email AS creatorEmail, reports.reason, reports.details,
                reporters.email AS reporterEmail, reports.created_at AS createdAt
         FROM reports JOIN artifacts ON artifacts.id = reports.artifact_id
           LEFT JOIN users AS creators ON creators.id = artifacts.created_by
           LEFT JOIN users AS reporters ON reporters.id = reports.user_id
         WHERE reports.resolved_at IS NULL ORDER BY reports.created_at, reports.id LIMIT ?`,
      )
      .bind(LIST_LIMIT),
    db.prepare("SELECT COUNT(*) AS n FROM reports WHERE resolved_at IS NULL"),
    db
      .prepare(
        `SELECT id AS artifactId, title, takedown_reason AS reason, taken_down_at AS takenDownAt
         FROM artifacts WHERE taken_down_at IS NOT NULL ORDER BY taken_down_at DESC LIMIT ?`,
      )
      .bind(LIST_LIMIT),
  ]);
  return {
    ok: true,
    reports: reports!.results as OpenReport[],
    openCount: (count!.results[0] as { n: number }).n,
    takenDown: takenDown!.results as TakenDown[],
  };
}

const resolveReports = (db: D1Database, artifactId: string) =>
  db.prepare("UPDATE reports SET resolved_at = ? WHERE artifact_id = ? AND resolved_at IS NULL").bind(Date.now(), artifactId);

/**
 * Stops showing an artifact, whoever made it, and resolves its reports. First in D1 and then in R2,
 * where the content Worker looks. Safe to repeat, also to change the reason.
 */
export async function takeDown(
  storage: Storage,
  admin: User,
  artifactId: string,
  text: string,
): Promise<{ ok: true; title: string } | NotAdmin | NoArtifact | { ok: false; error: "bad-reason" }> {
  if (!admin.isAdmin) return notAdmin;
  if (!ID_PATTERN.test(artifactId)) return noArtifact;
  const reason = text.trim();
  if (reason === "" || reason.length > MAX_TAKEDOWN_REASON_LENGTH) return { ok: false, error: "bad-reason" };

  const [updated] = await storage.DB.batch([
    storage.DB
      .prepare(
        `UPDATE artifacts SET taken_down_at = COALESCE(taken_down_at, ?), takedown_reason = ?
         WHERE id = ? RETURNING content_id AS contentId, title`,
      )
      .bind(Date.now(), reason, artifactId),
    resolveReports(storage.DB, artifactId),
  ]);
  const artifact = updated!.results[0] as { contentId: string; title: string } | undefined;
  if (!artifact) return noArtifact;
  await storage.FILES.put(deletedKey(artifact.contentId), "");
  return { ok: true, title: artifact.title };
}

/** Undoes a takedown. Safe to repeat, so it doesn't matter if the artifact wasn't taken down. */
export async function restore(
  storage: Storage,
  admin: User,
  artifactId: string,
): Promise<{ ok: true; title: string; isDeleted: boolean } | NotAdmin | NoArtifact> {
  if (!admin.isAdmin) return notAdmin;
  if (!ID_PATTERN.test(artifactId)) return noArtifact;
  const artifact = await storage.DB
    .prepare(
      `UPDATE artifacts SET taken_down_at = NULL, takedown_reason = NULL
       WHERE id = ? RETURNING content_id AS contentId, title, deleted_at AS deletedAt`,
    )
    .bind(artifactId)
    .first<{ contentId: string; title: string; deletedAt: number | null }>();
  if (!artifact) return noArtifact;
  if (artifact.deletedAt !== null) return { ok: true, title: artifact.title, isDeleted: true };

  const marker = deletedKey(artifact.contentId);
  await storage.FILES.delete(marker);
  // It may have been deleted, or taken down again, just before the marker was removed.
  const hidden = await storage.DB
    .prepare("SELECT deleted_at IS NOT NULL AS isDeleted FROM artifacts WHERE id = ? AND (deleted_at IS NOT NULL OR taken_down_at IS NOT NULL)")
    .bind(artifactId)
    .first<{ isDeleted: number }>();
  if (hidden) await storage.FILES.put(marker, "");
  return { ok: true, title: artifact.title, isDeleted: hidden?.isDeleted === 1 };
}

/** Resolves an artifact's open reports, and leaves the artifact as it is. */
export async function dismissReports(
  db: D1Database,
  admin: User,
  artifactId: string,
): Promise<{ ok: true; dismissed: number } | NotAdmin> {
  if (!admin.isAdmin) return notAdmin;
  const { meta } = await resolveReports(db, artifactId).run();
  return { ok: true, dismissed: meta.changes };
}
