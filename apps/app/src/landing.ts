/** The front page, at /. The same for everyone, so it reads no cookies and can be cached. */
import copyJs from "./landing/copy.js";
import css from "./landing/landing.css";
import html from "./landing/landing.html";
import { hashScript, page } from "./page";

const DESCRIPTION = "Postcard turns what your agent writes into a page people can open. Publish over MCP, and share by link.";

export async function landingPage(env: Env): Promise<Response> {
  const res = page(env, 200, "Postcard", `${html}<script>${copyJs}</script>`, {
    css,
    description: DESCRIPTION,
    scriptHash: await hashScript(copyJs),
  });
  res.headers.delete("x-robots-tag");
  res.headers.set("cache-control", "public, max-age=300");
  return res;
}
