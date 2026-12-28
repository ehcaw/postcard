import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { authProvider, login, logout, renewTokens } from "../src/login.ts";

const SERVER = new URL("https://postcard.test/mcp");
const ISSUER = "https://auth.test";
const realFetch = globalThis.fetch;

let folder: string;
let grants: URLSearchParams[];
let refreshToken: string;
const saved = () => JSON.parse(readFileSync(join(folder, "postcard/credentials.json"), "utf8"))[SERVER.href];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "postcard-login-"));
  vi.stubEnv("XDG_CONFIG_HOME", folder);
  grants = [];
  refreshToken = "r0";
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return Response.json({ resource: SERVER.href, authorization_servers: [ISSUER] });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
      });
    }
    if (url.href !== `${ISSUER}/token`) throw new Error(`unexpected fetch: ${url}`);
    const grant = new URLSearchParams(String(init?.body));
    grants.push(grant);
    // As at AuthKit, a refresh token works once.
    if (grant.get("grant_type") === "refresh_token" && grant.get("refresh_token") !== refreshToken) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    refreshToken = `r${grants.length}`;
    return Response.json({ access_token: `a${grants.length}`, token_type: "Bearer", expires_in: 300, refresh_token: refreshToken });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

const makeDue = () =>
  writeFileSync(
    join(folder, "postcard/credentials.json"),
    JSON.stringify({ [SERVER.href]: { ...saved(), renew_at: Date.now() - 1 } }),
  );

/** Plays the browser: AuthKit sends it back to the CLI's port. */
const browser = (url: URL, change: (params: URLSearchParams) => void = () => {}) => {
  const back = new URL(url.searchParams.get("redirect_uri")!);
  back.search = String(new URLSearchParams({ code: "c", state: url.searchParams.get("state")!, iss: ISSUER }));
  change(back.searchParams);
  return realFetch(back);
};

it("signs in with the browser, and keeps the tokens private", async () => {
  let opened: URL | undefined;
  await login(SERVER, () => {}, (url) => {
    opened = url;
    void browser(url);
  });
  expect(opened!.searchParams.get("client_id")).toBe("https://usepostcard.app/oauth/cli.json");
  expect(opened!.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  expect(opened!.searchParams.get("resource")).toBe(SERVER.href);
  expect(saved()).toMatchObject({ access_token: "a1", refresh_token: "r1" });
  expect(statSync(join(folder, "postcard/credentials.json")).mode & 0o777).toBe(0o600);
  expect(logout(SERVER)).toBe(true);
  expect(logout(SERVER)).toBe(false);
});

it("ignores a callback with the wrong state", async () => {
  await login(SERVER, () => {}, async (url) => {
    expect((await browser(url, (params) => params.set("state", "wrong"))).status).toBe(404);
    expect(grants).toHaveLength(0);
    await browser(url);
  });
  expect(grants).toHaveLength(1);
});

it("says so when sign-in is refused", async () => {
  const refused = login(SERVER, () => {}, (url) => void browser(url, (params) => params.delete("code")));
  await expect(refused).rejects.toThrow("cancelled or refused");
});

it("renews a token once when several commands need it", async () => {
  await login(SERVER, () => {}, (url) => void browser(url));
  await renewTokens(SERVER);
  expect(grants).toHaveLength(1); // Not due yet.

  makeDue();
  await Promise.all([renewTokens(SERVER), renewTokens(SERVER), renewTokens(SERVER)]);
  expect(grants).toHaveLength(2);
  expect(saved()).toMatchObject({ access_token: "a2", refresh_token: "r2" });
  expect(readdirSync(join(folder, "postcard"))).toEqual(["credentials.json"]);
});

it("asks for a new sign-in when the tokens can't be renewed", async () => {
  await login(SERVER, () => {}, (url) => void browser(url));
  refreshToken = "revoked";
  makeDue();
  await expect(renewTokens(SERVER)).rejects.toThrow("Run: postcard login");
  expect(authProvider(SERVER).tokens()).toBeUndefined();
});
