// Builds the editor page's script (ticket 51; DESIGN.md, "Editing together") into public/_editor/, which
// Cloudflare serves as a static asset, outside the Worker, so it doesn't count toward the Worker's size limit.
// The file name has the script's hash, so it can be cached for good (public/_headers). src/editor/manifest.json
// tells the Worker that name. Neither output is committed.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { build } from "esbuild";

const OUT = "public/_editor";
await rm(OUT, { recursive: true, force: true });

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
  metafile: true,
});

const [output] = Object.keys(result.metafile.outputs).filter((path) => path.endsWith(".js"));
await mkdir("src/editor", { recursive: true });
await writeFile("src/editor/manifest.json", JSON.stringify({ url: `/_editor/${basename(output)}` }) + "\n");
