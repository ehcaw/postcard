/**
 * Where the editor page's script (client/editor.ts) is served. It is a static asset, not part of the Worker,
 * and its name has its hash (scripts/build-editor.mjs), so it can be cached for good (public/_headers).
 */
import manifest from "./editor/manifest.json";

export const editorScriptUrl = (): string => manifest.url;
