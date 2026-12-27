/** The front page, at /. The same for everyone, so it reads no cookies and can be cached. */
import bridge from "./brand/bridge.svg";
import logo from "./brand/logo.svg";
import copyJs from "./landing/copy.js";
import css from "./landing/landing.css";
import template from "./landing/landing.html";
import { hashScript, page } from "./page";

const html = template.replace("{{logo}}", () => logo.trim()).replace("{{bridge}}", () => bridge.trim());

const DESCRIPTION = "Share information effortlessly. Ask your agent for an invitation, a report or a slideshow, and Postcard gives you a link to send.";

export async function landingPage(env: Env): Promise<Response> {
  const res = page(env, 200, "Postcard", `${html}<script>${copyJs}</script>`, {
    css,
    description: DESCRIPTION,
    preview: true,
    scriptHash: await hashScript(copyJs),
  });
  res.headers.delete("x-robots-tag");
  res.headers.set("cache-control", "public, max-age=300");
  return res;
}
