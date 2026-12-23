/** Content types for text files, from the file extension. */

const TEXT_TYPES: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  map: "application/json",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
  xml: "application/xml",
  csv: "text/csv",
  md: "text/markdown",
  vtt: "text/vtt",
};

/** Sent as text, these would be corrupt. Binary uploads come in milestone 4. */
const BINARY = new Set(
  "png jpg jpeg gif webp avif ico bmp woff woff2 ttf otf eot mp3 mp4 m4a wav ogg webm mov pdf zip gz wasm".split(" "),
);

/** The content type for a text file, or null if the extension means a binary file. */
export function textContentType(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const extension = dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
  if (BINARY.has(extension)) return null;
  const type = Object.hasOwn(TEXT_TYPES, extension) ? TEXT_TYPES[extension] : "text/plain";
  return `${type}; charset=utf-8`;
}
