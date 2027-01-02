/** A Yjs editor, as the editor page is, over a test WebSocket (sockets.ts). */
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";
import { connect } from "./sockets";

const SYNC = 0;
const FROM_SERVER = Symbol("server");

export async function connectEditor(path: string, headers: Record<string, string> = {}) {
  const socket = await connect(path, headers);
  const doc = new Y.Doc();
  const custom: { type: string; [key: string]: unknown }[] = [];
  const send = (write: (encoder: encoding.Encoder) => void) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, SYNC);
    write(encoder);
    socket.socket?.send(encoding.toUint8Array(encoder));
  };
  let seen = 0;
  const handle = () => {
    for (; seen < socket.messages.length; seen++) {
      const data = socket.messages[seen];
      if (typeof data === "string") {
        if (data.startsWith("__YPS:")) custom.push(JSON.parse(data.slice(6)));
        continue;
      }
      const decoder = decoding.createDecoder(new Uint8Array(data as ArrayBuffer));
      if (decoding.readVarUint(decoder) !== SYNC) continue; // Awareness.
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, SYNC);
      sync.readSyncMessage(decoder, encoder, doc, FROM_SERVER);
      if (encoding.length(encoder) > 1) socket.socket?.send(encoding.toUint8Array(encoder));
    }
  };
  socket.socket?.addEventListener("message", () => queueMicrotask(handle));
  handle();
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== FROM_SERVER) send((encoder) => sync.writeUpdate(encoder, update));
  });
  if (socket.socket) send((encoder) => sync.writeSyncStep1(encoder, doc));
  return { ...socket, doc, custom, text: (path: string) => doc.getText(`file:${path}`) };
}

/** A raw Yjs update that sets a file's text, as a viewer trying to write would send it. */
export function updateMessage(path: string, text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText(`file:${path}`).insert(0, text);
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, SYNC);
  sync.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
  return encoding.toUint8Array(encoder);
}
