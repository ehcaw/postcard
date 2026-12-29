/**
 * Sign-in, the same way as any other MCP client: in the browser at AuthKit, which sends the result
 * back to a port on this computer. The MCP SDK runs the OAuth steps, and renews the short-lived tokens.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";

/** Served by apps/app/src/cli-client.ts. The same for every server, because AuthKit can't fetch one from localhost. */
const CLIENT_METADATA_URL = "https://usepostcard.app/oauth/cli.json";
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
/** Renew this long before a token expires, so that it lasts for the whole command. */
const RENEW_EARLY_MS = 60 * 1000;
/** Renewing takes a moment, so an older lock was left by a command that was stopped. */
const STALE_LOCK_MS = 30 * 1000;

// --- Stored tokens, by server ---

const credentialsPath = () =>
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "postcard", "credentials.json");

type Credentials = StoredOAuthTokens & { renew_at?: number };

function readCredentials(): Record<string, Credentials> {
  const path = credentialsPath();
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`${path} is damaged. Delete it, then run: postcard login`);
  }
}

function saveCredentials(server: string, tokens: Credentials | undefined) {
  const path = credentialsPath();
  const { [server]: _old, ...others } = readCredentials();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Renamed into place, so another command never reads half a file.
  const temporary = `${path}.${process.pid}`;
  writeFileSync(temporary, JSON.stringify(tokens ? { ...others, [server]: tokens } : others, null, 2), { mode: 0o600 });
  renameSync(temporary, path);
}

/** Forgets the tokens. Returns false if there were none. */
export function logout(server: URL): boolean {
  if (!readCredentials()[server.href]) return false;
  const path = credentialsPath();
  saveCredentials(server.href, undefined);
  if (Object.keys(readCredentials()).length === 0) rmSync(path);
  return true;
}

// --- OAuth ---

/** Without `browser`, sign-in can only renew tokens. When that fails, it asks for `postcard login`. */
export function authProvider(
  server: URL,
  browser?: { redirectUrl: string; state: string; open: (url: URL) => void },
): OAuthClientProvider {
  let client: StoredOAuthClientInformation | undefined;
  let discovery: OAuthDiscoveryState | undefined;
  let verifier = "";
  let lastRead: Credentials | undefined;
  const redirectUrl = browser?.redirectUrl ?? "http://127.0.0.1/callback";
  return {
    redirectUrl,
    clientMetadataUrl: CLIENT_METADATA_URL,
    clientMetadata: {
      client_name: "Postcard CLI",
      redirect_uris: [redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    sdkLogger: {},
    state: () => browser?.state ?? "",
    clientInformation: () => client,
    saveClientInformation: (value) => void (client = value),
    discoveryState: () => discovery,
    saveDiscoveryState: (value) => void (discovery = value),
    codeVerifier: () => verifier,
    saveCodeVerifier: (value) => void (verifier = value),
    tokens: () => (lastRead = readCredentials()[server.href]),
    saveTokens: (tokens) => {
      const { expires_in: seconds } = tokens;
      // At most halfway, so that very short tokens aren't renewed every time.
      const lasts = seconds === undefined ? undefined : Math.max(seconds * 1000 - RENEW_EARLY_MS, seconds * 500);
      saveCredentials(server.href, { ...tokens, ...(lasts !== undefined && { renew_at: Date.now() + lasts }) });
    },
    invalidateCredentials: (scope) => {
      if (scope !== "all" && scope !== "tokens") return;
      // If another command just renewed them, keep its new ones. The SDK tries again with those.
      if (readCredentials()[server.href]?.refresh_token === lastRead?.refresh_token) saveCredentials(server.href, undefined);
    },
    redirectToAuthorization: (url) => {
      if (!browser) throw new Error("You aren't signed in. Run: postcard login");
      browser.open(url);
    },
  };
}

/**
 * Renews the tokens if they are about to expire. A refresh token works once, so commands that run at
 * the same moment take turns, and the later ones find the tokens that the first one saved.
 */
export async function renewTokens(server: URL): Promise<void> {
  const isDue = () => (readCredentials()[server.href]?.renew_at ?? Infinity) <= Date.now();
  if (!isDue()) return;
  const lock = `${credentialsPath()}.lock`;
  while (!tryLock(lock)) await sleep(50);
  try {
    if (isDue()) await auth(authProvider(server), { serverUrl: server });
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function tryLock(lock: string): boolean {
  try {
    mkdirSync(lock); // Fails if it exists, in one step.
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  try {
    if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) rmdirSync(lock);
  } catch {
    // The other command just finished.
  }
  return false;
}

export async function login(server: URL, log: (message: string) => void, openUrl = openBrowser): Promise<void> {
  const state = randomBytes(24).toString("base64url");
  const { promise: callback, resolve, reject } = Promise.withResolvers<URLSearchParams>();
  const listener = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    // Another page or program can call this port too, but doesn't know the state.
    if (url.pathname !== "/callback" || url.searchParams.get("state") !== state) {
      response.writeHead(404).end("Not found");
      return;
    }
    response
      .writeHead(200, { "content-type": "text/plain; charset=utf-8", connection: "close" })
      .end("You can close this tab and go back to the terminal.");
    resolve(url.searchParams);
  });
  listener.on("error", reject);
  await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
  const timer = setTimeout(() => reject(new Error("Nobody signed in within 5 minutes. Try again.")), LOGIN_TIMEOUT_MS);
  try {
    const provider = authProvider(server, {
      redirectUrl: `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`,
      state,
      open: (url) => {
        log(`Sign in in your browser. If it didn't open, go to:\n${url}`);
        openUrl(url);
      },
    });
    await auth(provider, { serverUrl: server, forceReauthorization: true });
    const params = await callback;
    const code = params.get("code");
    if (!code) throw new Error("Sign-in was cancelled or refused.");
    await auth(provider, { serverUrl: server, authorizationCode: code, iss: params.get("iss") ?? undefined });
  } finally {
    clearTimeout(timer);
    listener.close();
  }
}

function openBrowser(url: URL) {
  if (url.protocol !== "https:" && url.protocol !== "http:") return;
  const [command, ...args] =
    process.platform === "darwin"
      ? ["open"]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler"]
        : ["xdg-open"];
  execFile(command!, [...args, url.href], () => {}); // The link was printed too, so a failure is fine.
}
