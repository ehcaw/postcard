// Builds the editor page's script (ticket 51; DESIGN.md, "Editing together") into public/_editor/, which
// Cloudflare serves as a static asset, outside the Worker, so it doesn't count toward the Worker's size limit.
// The file name has the script's hash, so it can be cached for good (public/_headers). src/editor/manifest.json
// tells the Worker that name. Neither output is committed.
//
// Wrangler runs this before every reload of `wrangler dev`, and reloads again when its outputs change. So it
// writes nothing if the script is the same, or dev would reload in a loop and drop every WebSocket.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { build } from "esbuild";

const OUT = "public/_editor";
const MANIFEST = "src/editor/manifest.json";

const result = await build({
  entryPoints: ["client/editor.ts"],
  outdir: OUT,
  entryNames: "editor-[hash]",
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2022",
  legalComments: "eof",
  logLevel: "warning",
  write: false,
});

const [script] = result.outputFiles.filter((file) => file.path.endsWith(".js"));
const manifest = JSON.stringify({ url: `/_editor/${basename(script.path)}` }) + "\n";
const current = await readFile(MANIFEST, "utf8").catch(() => null);
const built = await readFile(script.path).then(() => true, () => false);

if (current !== manifest || !built) {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  for (const file of result.outputFiles) await writeFile(file.path, file.contents);
  await mkdir("src/editor", { recursive: true });
  await writeFile(MANIFEST, manifest);
}
