/** The agent skill, hosted at /SKILL.md and returned by the get_skill tool. docs/skill.md carries the same text. */
import { json } from "@postcard/shared";
import skill from "./skill.md";

/** The skill text, shared by /SKILL.md and the get_skill MCP tool. */
export const SKILL_TEXT = skill;

export const SKILL_PATHS = ["/SKILL.md", "/skill.md"];

export function skillResponse(request: Request): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "method not allowed" }, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  return new Response(request.method === "HEAD" ? null : SKILL_TEXT, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}
