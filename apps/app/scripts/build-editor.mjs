// Builds the editor page's script (ticket 51; DESIGN.md, "Editing together") into src/editor/editor.js,
// which the Worker imports as text. The output isn't committed.
import { build } from "esbuild";

await build({
  entryPoints: ["client/editor.ts"],
  outfile: "src/editor/editor.js",
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2022",
  legalComments: "eof",
  logLevel: "warning",
});
