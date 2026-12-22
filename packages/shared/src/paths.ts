import { MAX_PATH_LENGTH } from "./limits";

/** Every version must have this file: the wrapper page loads it first. */
export const ENTRY_PATH = "index.html";

// Control characters, backslash, URL query and fragment markers, and percent
// (a URL would decode it, so "%2e%2e" could turn into "..").
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\\?#%]/;

/**
 * Checks a file path inside an artifact, such as "css/site.css".
 * Returns null if it is valid, or the reason it isn't.
 */
export function checkPath(path: string): string | null {
  if (path.length === 0) return "path is empty";
  if (path.length > MAX_PATH_LENGTH) return `path is longer than ${MAX_PATH_LENGTH} characters`;
  if (path.startsWith("/")) return "path must be relative, not start with /";
  if (FORBIDDEN_CHARS.test(path)) return "path has a control character, \\, ?, # or %";
  for (const segment of path.split("/")) {
    if (segment === "") return "path has an empty segment (// or a trailing /)";
    if (segment === "." || segment === "..") return "path has a . or .. segment";
  }
  return null;
}
