/** The editor page's script (client/editor.ts), served with a hash in its URL so it can be cached for good. */
import editorJs from "./editor/editor.js";
import { hashScript } from "./page";

const hash = hashScript(editorJs).then((h) => h.replace(/[^A-Za-z0-9]/g, "").slice(0, 16));

export const editorScriptUrl = async () => `/_editor/editor.js?v=${await hash}`;

export async function serveEditorScript(url: URL): Promise<Response> {
  const fresh = url.searchParams.get("v") === (await hash);
  return new Response(editorJs, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      // An old or missing hash still gets the script, but only for a minute.
      "cache-control": fresh ? "public, max-age=31536000, immutable" : "public, max-age=60",
      "x-content-type-options": "nosniff",
    },
  });
}
