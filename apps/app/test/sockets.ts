/** WebSocket connections to the app, as a browser makes them. */
import { exports } from "cloudflare:workers";
import { vi } from "vitest";

const ORIGIN = "https://usepostcard.app";

/** Connects, and records what arrives. `path` starts with "/". */
export async function connect(path: string, headers: Record<string, string> = {}) {
  const res = await exports.default.fetch(ORIGIN + path, { headers: { origin: ORIGIN, upgrade: "websocket", ...headers } });
  const socket = res.webSocket;
  if (!socket) return { status: res.status, messages: [], closed: () => undefined, close: () => {} };
  const messages: unknown[] = [];
  let code: number | undefined;
  socket.binaryType = "arraybuffer";
  socket.addEventListener("message", (event) => void messages.push(event.data));
  socket.addEventListener("close", (event) => void (code = event.code));
  socket.accept();
  return { status: res.status, messages, closed: () => code, close: () => socket.close(1000), socket };
}

/** Waits until this holds. For things that must not happen, wait for something later first. */
export const until = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 5000, interval: 10 });
