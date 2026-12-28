/** What each account may use, and what it has used (DESIGN.md, "Limits"). */
import {
  MAX_STORED_BYTES,
  MAX_UPLOAD_BYTES_PER_DAY,
  MAX_VERSIONS_PER_DAY,
  MAX_VERSIONS_PER_DAY_OVERALL,
} from "@postcard/shared";
import { DAY_MS, startOfDay } from "./day";
import type { User } from "./users";

/** `resetsAt` is in milliseconds since the epoch. "everyone" is the limit for all accounts together. */
export type DailyLimit = { ok: false; error: "daily-limit"; scope: "account" | "everyone"; resetsAt: number };
export type StorageLimit = { ok: false; error: "storage-limit"; storedBytes: number; newBytes: number };

/** Files of deleted artifacts count until they are erased, because they still take up space. */
const STORED = `(SELECT COALESCE(SUM(versions.bytes), 0) FROM versions JOIN artifacts ON artifacts.id = versions.artifact_id
  WHERE versions.created_by = ?1 AND artifacts.purged_at IS NULL)`;
/** Versions of deleted artifacts count too. */
const VERSIONS_TODAY = "(SELECT COUNT(*) FROM versions WHERE created_by = ?1 AND created_at >= ?2)";

/**
 * Returns null if the account may publish a version that adds `newBytes` to R2.
 *
 * Runs before anything is written. Publishes at the same moment can each see the last free place
 * and go slightly over, which is fine: the limits are far below what the free tier allows.
 */
export async function checkQuota(db: D1Database, user: User, newBytes: number): Promise<DailyLimit | StorageLimit | null> {
  const today = startOfDay();
  const used = await db
    .prepare(
      `SELECT ${VERSIONS_TODAY} AS mine, ${STORED} AS stored,
              (SELECT COUNT(*) FROM versions WHERE created_at >= ?2) AS everyone`,
    )
    .bind(user.id, today)
    .first<{ mine: number; stored: number; everyone: number }>();
  const { mine, stored, everyone } = used!;
  const resetsAt = today + DAY_MS;
  if (mine >= MAX_VERSIONS_PER_DAY) return { ok: false, error: "daily-limit", scope: "account", resetsAt };
  if (everyone >= MAX_VERSIONS_PER_DAY_OVERALL) return { ok: false, error: "daily-limit", scope: "everyone", resetsAt };
  // An edit that adds nothing, such as deleting a file, always fits.
  if (newBytes > 0 && stored + newBytes > MAX_STORED_BYTES) {
    return { ok: false, error: "storage-limit", storedBytes: stored, newBytes };
  }
  return null;
}

const inMB = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10;

/** For `whoami`. */
export async function findUsage(db: D1Database, user: User) {
  const row = await db
    .prepare(
      `SELECT ${VERSIONS_TODAY} AS versions, ${STORED} AS stored,
              (SELECT COALESCE(SUM(size), 0) FROM uploads WHERE user_id = ?1 AND created_at >= ?2) AS uploaded`,
    )
    .bind(user.id, startOfDay())
    .first<{ versions: number; stored: number; uploaded: number }>();
  return {
    versions_today: row!.versions,
    max_versions_per_day: MAX_VERSIONS_PER_DAY,
    uploaded_mb_today: inMB(row!.uploaded),
    max_upload_mb_per_day: inMB(MAX_UPLOAD_BYTES_PER_DAY),
    stored_mb: inMB(row!.stored),
    max_stored_mb: inMB(MAX_STORED_BYTES),
  };
}
