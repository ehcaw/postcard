/** Publishing limits from DESIGN.md ("Limits"). 1 MB here means 1 MiB. */

const MiB = 1024 * 1024;

/** Largest single file, in bytes. */
export const MAX_FILE_BYTES = 5 * MiB;

/** Largest version (every file in its manifest, including unchanged ones), in bytes. */
export const MAX_VERSION_BYTES = 25 * MiB;

/** Most text (UTF-8 bytes of string contents) accepted in one publish call. */
export const MAX_TEXT_BYTES_PER_CALL = 1 * MiB;

/** Most Markdown (UTF-8 bytes) rendered in one publish call, to limit CPU time. */
export const MAX_MARKDOWN_BYTES_PER_CALL = 100 * 1024;

/** Largest sheet: rows, not counting the header, and cells. Limits CPU time. */
export const MAX_SHEET_ROWS = 2000;
export const MAX_SHEET_CELLS = 40_000;

/** Longest file path, in characters. */
export const MAX_PATH_LENGTH = 256;

/** Most files in one version. The theme's files don't count. */
export const MAX_FILES_PER_VERSION = 100;

/** Most files in one `create` call. The theme's files don't count. */
export const MAX_FILES_PER_CREATE = 50;

/** Most files one `edit` call may add, replace, or change. Deleted files don't count. */
export const MAX_CHANGED_FILES_PER_EDIT = 20;

/** Most text replacements in one `edit` call. */
export const MAX_REPLACEMENTS_PER_EDIT = 50;

/** Most versions published per UTC day, by one account. */
export const MAX_VERSIONS_PER_DAY = 50;

/** Most versions published per UTC day, by all accounts together. */
export const MAX_VERSIONS_PER_DAY_OVERALL = 200;

/** Most bytes one account can keep in R2. Deleted artifacts count until their files are erased. */
export const MAX_STORED_BYTES = 500 * MiB;

/** How long the files of a deleted artifact are kept. */
export const PURGE_AFTER_DAYS = 30;

/** Most uploaded files in one `request_upload`, `create`, or `edit` call. */
export const MAX_UPLOADS_PER_CALL = 20;

/** Most upload bytes asked for per UTC day, by one account. */
export const MAX_UPLOAD_BYTES_PER_DAY = 100 * MiB;

/** Most upload bytes asked for per UTC day, by all accounts together. */
export const MAX_UPLOAD_BYTES_PER_DAY_OVERALL = 200 * MiB;

/** Longest artifact title, in characters. */
export const MAX_TITLE_LENGTH = 200;

/** Longest version note, in characters. */
export const MAX_NOTE_LENGTH = 200;

/** Longest text in a report, and longest reason for a takedown, in characters. */
export const MAX_REPORT_LENGTH = 1000;
export const MAX_TAKEDOWN_REASON_LENGTH = 500;

/** Most reports waiting for the admin, for one artifact. */
export const MAX_OPEN_REPORTS_PER_ARTIFACT = 20;

/** Most reports per UTC day, for all artifacts together. */
export const MAX_REPORTS_PER_DAY = 200;

/** Most artifacts per UTC day that the admin gets an email about. */
export const MAX_REPORT_EMAILS_PER_DAY = 20;
