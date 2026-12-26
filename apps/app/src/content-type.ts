/** Content types, from the file extension. */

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
  txt: "text/plain",
};

/** Sent as text, these would be corrupt, so they must be uploaded. */
const BINARY_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  ico: "image/x-icon",
  bmp: "image/bmp",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  eot: "application/vnd.ms-fontobject",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  pdf: "application/pdf",
  zip: "application/zip",
  gz: "application/gzip",
  wasm: "application/wasm",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
};

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

const lookup = (types: Record<string, string>, extension: string) =>
  Object.hasOwn(types, extension) ? types[extension]! : null;

const asText = (type: string) => `${type}; charset=utf-8`;

/** The content type for a file sent as text, or null if the extension means a binary file. */
export function textContentType(path: string): string | null {
  const extension = extensionOf(path);
  if (lookup(BINARY_TYPES, extension)) return null;
  return asText(lookup(TEXT_TYPES, extension) ?? "text/plain");
}

/** The content type for an uploaded file. One we don't know may be binary, so browsers download it. */
export function uploadContentType(path: string): string {
  const extension = extensionOf(path);
  const text = lookup(TEXT_TYPES, extension);
  return text ? asText(text) : (lookup(BINARY_TYPES, extension) ?? "application/octet-stream");
}

/** Why this file can't be uploaded, or null if it can. We render these, or add the theme and check their links. */
export const mustBeText = (path: string) =>
  ["html", "htm", "md"].includes(extensionOf(path))
    ? "HTML and Markdown files can't be uploaded. Send the text in content instead"
    : null;
