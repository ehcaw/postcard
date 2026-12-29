/** Reads local files into the shape that create and edit take. */
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { UsageError } from "./args.ts";

type LocalFile = { path: string; bytes: Buffer };
export type FileInput = { path: string; content: string } | { path: string; upload_id: string };
export type Upload = { upload_id: string; upload_url: string };
export type RequestUploads = (files: { filename: string; size: number }[]) => Promise<Upload[]>;

export async function readLocalFiles(args: string[], warn: (message: string) => void): Promise<LocalFile[]> {
  const files = new Map<string, string>();
  const add = (path: string, source: string) => {
    if (files.has(path)) throw new UsageError(`Two files would be published as ${path}: ${files.get(path)} and ${source}`);
    files.set(path, source);
  };

  async function addFolder(folder: string, prefix: string) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const source = join(folder, entry.name);
      const path = prefix + entry.name;
      // Hidden files are often private, such as .env and .git.
      if (entry.name.startsWith(".")) warn(`Skipped hidden ${source}`);
      else if (entry.isDirectory()) await addFolder(source, `${path}/`);
      else if (entry.isFile()) add(path, source);
      else warn(`Skipped ${source}, which isn't a plain file`);
    }
  }

  for (const arg of args) {
    const equals = existsSync(arg) ? -1 : arg.indexOf("=");
    const source = arg.slice(equals + 1);
    const published = equals > 0 ? arg.slice(0, equals) : undefined;
    if (!existsSync(source)) throw new UsageError(`No such file: ${source}`);
    if ((await stat(source)).isDirectory()) {
      await addFolder(source, published === undefined ? "" : `${published.replace(/\/+$/, "")}/`);
    } else {
      add(published ?? basename(source), source);
    }
  }
  return Promise.all(Array.from(files, async ([path, source]) => ({ path, bytes: await readFile(source) })));
}

/** Text goes in the call itself. Everything else is uploaded first. */
export async function toFileInputs(files: LocalFile[], requestUploads: RequestUploads, fetchFn = fetch): Promise<FileInput[]> {
  const read = files.map((file) => ({ ...file, content: asText(file.bytes) }));
  const binary = read.filter(({ content }) => content === null);
  const uploads =
    binary.length === 0
      ? []
      : await requestUploads(binary.map(({ path, bytes }) => ({ filename: path, size: bytes.byteLength })));
  if (uploads.length !== binary.length) throw new Error("The server didn't give an upload link for every file.");

  await Promise.all(
    binary.map(async ({ path, bytes }, i) => {
      const response = await fetchFn(uploads[i]!.upload_url, { method: "PUT", body: new Uint8Array(bytes) });
      if (!response.ok) throw new Error(`Uploading ${path} failed (${response.status}): ${await response.text()}`);
    }),
  );
  return read.map(({ path, bytes, content }) =>
    content === null
      ? { path, upload_id: uploads[binary.findIndex((file) => file.bytes === bytes)]!.upload_id }
      : { path, content },
  );
}

/** The exact text, or null if the bytes aren't text. */
function asText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}
