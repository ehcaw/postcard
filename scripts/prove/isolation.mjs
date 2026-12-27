#!/usr/bin/env node
// Proves artifact isolation in a real Chromium browser (DESIGN.md, "Isolation results").
//
//   node scripts/prove/isolation.mjs [path to a Chromium browser binary]
//
// Runs both real Workers locally under their real hostnames, publishes the two
// artifacts in scripts/prove/artifacts through /mcp, and opens them through the
// real wrapper page. Every hostname resolves to this script, so it also plays the
// outside site and records each request that reaches it. Nothing leaves the machine.
import { execFileSync, spawn } from "node:child_process";
import dgram from "node:dgram";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const BROWSER = process.argv[2] ?? [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Helium.app/Contents/MacOS/Helium",
].find(existsSync);
if (!BROWSER) throw new Error("no Chromium browser found; pass its path");
const APP = "usepostcard.app";
const OUTSIDE = "outside.example";
const tmp = mkdtempSync(join(tmpdir(), "postcard-prove-"));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const cleanup = [() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })];

/** Accepted gaps, explained in DESIGN.md ("Isolation results"). */
const KNOWN_GAPS = new Set(["webrtc", "attacker can't set a cookie that the victim sees"]);

let failures = 0;
const report = (name, ok, detail = "") => {
  const known = !ok && KNOWN_GAPS.has(name);
  if (!ok && !known) failures++;
  console.log(`${ok ? "pass" : known ? "GAP " : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

// --- Workers ---

async function startWorkers() {
  const wranglerPkg = createRequire(join(ROOT, "apps/app/package.json")).resolve("wrangler/package.json");
  const { Miniflare, convertV4MiniflareOptions } = createRequire(wranglerPkg)("miniflare");
  const jwk = (key) => crypto.subtle.exportKey("jwk", key);

  const token = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const [priv, pub] = await Promise.all([jwk(token.privateKey), jwk(token.publicKey)]);
  const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
  // Signs the MCP login, as AuthKit does.
  const login = await crypto.subtle.generateKey(rsa, true, ["sign", "verify"]);
  const loginPub = await jwk(login.publicKey);

  const authkit = "test-authkit.example";
  const b64 = (v) => Buffer.from(v).toString("base64url");
  const sign = async (claims) => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const unsigned = [{ alg: "RS256", kid: "k" }, { ...claims, exp }].map((part) => b64(JSON.stringify(part))).join(".");
    return `${unsigned}.${b64(await crypto.subtle.sign(rsa, login.privateKey, Buffer.from(unsigned)))}`;
  };
  const mcpToken = await sign({ iss: `https://${authkit}`, aud: `https://${APP}/mcp`, sub: "user_prove" });

  const worker = (name, bindings, extra = {}) => {
    const out = join(tmp, name);
    execFileSync("pnpm", ["exec", "wrangler", "deploy", "--dry-run", "--outdir", out], {
      cwd: join(ROOT, "apps", name),
      stdio: "pipe",
    });
    const types = { ".js": "ESModule", ".css": "Text", ".txt": "Text", ".woff2": "Data", ".wasm": "CompiledWasm" };
    const modules = readdirSync(out)
      .map((f) => ({ path: join(out, f), type: /-(slides|sheet)\.js$/.test(f) ? "Text" : types[f.slice(f.lastIndexOf("."))] }))
      .filter((m) => m.type)
      .sort((a, b) => Number(b.path.endsWith("index.js")) - Number(a.path.endsWith("index.js")));
    return {
      name,
      modules,
      modulesRoot: out,
      compatibilityDate: "2026-12-01",
      r2Buckets: { FILES: "files" },
      bindings: { CONTENT_DOMAIN: "pointer.ink", ...bindings },
      ...extra,
    };
  };

  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [
      worker(
        "app",
        { AUTHKIT_DOMAIN: authkit, TOKEN_PRIVATE_KEY: JSON.stringify({ kty: priv.kty, crv: priv.crv, x: priv.x, d: priv.d }) },
        {
          d1Databases: { DB: "db" },
          // Stands in for the key set of AuthKit. The Worker's own login check runs as usual.
          outboundService: () => Response.json({ keys: [{ kid: "k", kty: loginPub.kty, n: loginPub.n, e: loginPub.e }] }),
        },
      ),
      worker("content", { TOKEN_PUBLIC_KEY: JSON.stringify({ kty: pub.kty, crv: pub.crv, x: pub.x }) }),
    ],
  }));
  cleanup.push(() => mf.dispose());

  const db = await mf.getD1Database("DB", "app");
  const dir = join(ROOT, "apps/app/migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(dir, file), "utf8").replace(/--.*$/gm, "");
    for (const statement of sql.split(";").map((s) => s.trim()).filter(Boolean)) await db.prepare(statement).run();
  }
  // The MCP login and the web session are both the owner's.
  const owner = "u0000000000000000001";
  await db.prepare("UPDATE users SET workos_user_id = 'user_prove' WHERE id = ?").bind(owner).run();
  const session = b64(crypto.getRandomValues(new Uint8Array(32)));
  const hash = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.from(session))));
  await db.prepare("INSERT INTO sessions (id_hash, user_id, workos_session_id, expires_at) VALUES (?, ?, 'session_prove', ?)")
    .bind(hash, owner, Date.now() + 3600_000).run();
  return { app: await mf.getWorker("app"), content: await mf.getWorker("content"), mcpToken, cookie: `__Host-session=${session}` };
}

async function publish({ app, mcpToken }, folder) {
  const dir = join(ROOT, "scripts/prove/artifacts", folder);
  const files = readdirSync(dir).map((path) => ({ path, content: readFileSync(join(dir, path), "utf8") }));
  const res = await app.fetch(`https://${APP}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${mcpToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "create", arguments: { title: `Isolation test: ${folder}`, theme: "none", files } },
    }),
  });
  const text = await res.text();
  const data = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))?.slice(6);
  const url = JSON.parse(data ?? "{}").result?.structuredContent?.url;
  if (!url) throw new Error(`publishing ${folder} failed: ${res.status} ${text.slice(0, 500)}`);
  return url;
}

// --- Network: every hostname lands here ---

/** Paths requested from the outside site. */
const reached = new Set();
/** Hosts and share link paths served without our policy, to prove that each attack works without it. */
const bare = new Set();

async function startNetwork(workers) {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test",
    "-keyout", join(tmp, "key.pem"), "-out", join(tmp, "cert.pem")], { stdio: "pipe" });

  const handle = async (req, res) => {
    const host = (req.headers.host ?? "").split(":")[0];
    try {
      if (host === OUTSIDE) {
        reached.add(req.url);
        res.writeHead(200, { "access-control-allow-origin": "*", "content-type": "text/html" }).end("outside");
        return;
      }
      const target = host === APP ? workers.app : host.endsWith(".pointer.ink") ? workers.content : null;
      if (!target) return void res.writeHead(404).end();
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !/^(connection|host|upgrade.*|accept-encoding)$/.test(k)));
      if (host === APP) headers.cookie = workers.cookie;
      const out = await target.fetch(`https://${host}${req.url}`, { method: req.method, headers, redirect: "manual" });
      const body = Buffer.from(await out.arrayBuffer());
      const outHeaders = Object.fromEntries(out.headers);
      if (bare.has(host) || bare.has(req.url)) {
        delete outHeaders["content-security-policy"];
        // The wrapper page names the artifact's host, which then goes unprotected too.
        if (host === APP) bare.add(/https:\/\/([^/]+)\/t\//.exec(body)?.[1]);
        outHeaders["cache-control"] = "no-store";
      }
      res.writeHead(out.status, outHeaders);
      res.end(body);
    } catch (err) {
      console.error("proxy error", err);
      res.writeHead(502).end();
    }
  };
  const onUpgrade = (req, socket) => {
    if ((req.headers.host ?? "").startsWith(OUTSIDE)) reached.add(req.url);
    socket.destroy();
  };
  const plain = http.createServer(handle).on("upgrade", onUpgrade);
  const tls = https
    .createServer({ key: readFileSync(join(tmp, "key.pem")), cert: readFileSync(join(tmp, "cert.pem")) }, handle)
    .on("upgrade", onUpgrade);
  // One port for http and https: a TLS connection starts with byte 0x16.
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.once("readable", () => {
      const first = socket.read(1);
      if (!first) return socket.destroy();
      socket.unshift(first);
      (first[0] === 0x16 ? tls : plain).emit("connection", socket);
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));

  const stunPorts = {};
  for (const label of ["guarded", "bare"]) {
    const udp = dgram.createSocket("udp4").on("message", () => reached.add(`/webrtc-${label}`));
    await new Promise((ok) => udp.bind(0, "127.0.0.1", ok));
    cleanup.push(() => udp.close());
    stunPorts[label] = udp.address().port;
  }
  cleanup.push(() => server.close());
  return { port: server.address().port, stunPorts };
}

// --- Browser, over the DevTools protocol ---

async function startBrowser(port) {
  const profile = join(tmp, "profile");
  const child = spawn(BROWSER, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
    // Extensions (some browsers bundle an ad blocker) must not do our policy's job.
    "--disable-extensions", "--disable-component-extensions-with-background-pages",
    "--ignore-certificate-errors", `--host-resolver-rules=MAP * 127.0.0.1:${port}`, "--disable-quic", "about:blank",
  ], { stdio: "ignore" });
  cleanup.push(async () => { const gone = new Promise((ok) => child.once("exit", ok)); child.kill(); await gone; });

  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; !existsSync(portFile) || readFileSync(portFile, "utf8").split("\n").length < 2; i++) {
    if (i > 100) throw new Error("browser didn't start");
    await sleep(100);
  }
  const [debugPort, path] = readFileSync(portFile, "utf8").split("\n");
  const ws = new WebSocket(`ws://127.0.0.1:${debugPort}${path}`);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });

  let nextId = 0;
  const waiting = new Map();
  /** Iframe sessions, by the session of the tab that holds them. */
  const frames = new Map();
  const send = (method, params = {}, sessionId) =>
    new Promise((ok, fail) => {
      const id = ++nextId;
      waiting.set(id, { ok, fail, method });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      const { ok, fail, method } = waiting.get(msg.id);
      waiting.delete(msg.id);
      return msg.error ? fail(new Error(`${method}: ${msg.error.message}`)) : ok(msg.result);
    }
    if (msg.method === "Target.attachedToTarget" && msg.params.targetInfo.type === "iframe") {
      frames.set(msg.sessionId, msg.params.sessionId);
    }
  };

  const evaluate = async (session, expression) => {
    const { result, exceptionDetails } = await send(
      "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, session);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };

  /** Opens a share link in a new tab, and waits until `ready` is true inside the artifact. */
  const open = async (url, ready) => {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId: tab } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, tab);
    await send("Page.navigate", { url }, tab);
    for (let i = 0; i < 100; i++) {
      const frame = frames.get(tab);
      if (frame && (await evaluate(frame, ready).catch(() => false))) {
        return {
          run: (expression) => evaluate(frame, expression),
          tabUrl: () => evaluate(tab, "location.href"),
          close: () => send("Target.closeTarget", { targetId }),
        };
      }
      await sleep(100);
    }
    throw new Error(`artifact didn't load: ${url}`);
  };
  // Helium reloads every tab once, shortly after it starts. Let that pass first.
  await sleep(5000);
  return { open, version: (await send("Browser.getVersion")).product };
}

// --- Checks ---

async function main() {
  const workers = await startWorkers();
  const victimLink = await publish(workers, "victim");
  const attackerLink = await publish(workers, "attacker");
  const bareLink = await publish(workers, "attacker");
  const network = await startNetwork(workers);
  bare.add(new URL(bareLink).pathname);
  const browser = await startBrowser(network.port);
  console.log(`${browser.version}\n`);
  const outside = (name) => `https://${OUTSIDE}/${encodeURIComponent(name)}`;
  const got = (name) => reached.has(`/${encodeURIComponent(name)}`);
  const attackReady = "!!window.crossArtifactAttack";

  console.log("Control: the outside site is reachable, and the victim can read its own data");
  const victim = await browser.open(victimLink, "window.done === true");
  for (const [name, ok] of Object.entries(await victim.run("window.results"))) report(`victim reads own ${name}`, ok);
  const victimFile = await victim.run('new URL("secret.txt", location.href).href');

  console.log("\nAnother artifact's storage and files (the victim is open in another tab)");
  const attacker = await browser.open(attackerLink, attackReady);
  // The attacker is given the victim's full signed URL, which it could not normally know.
  const found = await attacker.run(`crossArtifactAttack(${JSON.stringify(victimFile)})`);
  for (const [name, leaked] of Object.entries(found)) report(name, !leaked);

  const attackerPage = new URL(await attacker.run("location.href"));
  const victimUrl = new URL(victimFile);
  const status = async (url) => (await workers.content.fetch(url)).status;
  const [attackerToken, victimToken] = [attackerPage, victimUrl].map((u) => u.pathname.split("/")[2]);
  report("control: victim's token on victim's host is served", (await status(victimFile)) === 200);
  report("attacker's token on victim's host is refused",
    (await status(`${victimUrl.origin}/t/${attackerToken}/secret.txt`)) === 403);
  report("victim's token on attacker's host is refused",
    (await status(`${attackerPage.origin}/t/${victimToken}/secret.txt`)) === 403);

  await attacker.run('document.cookie = "planted=1; Domain=pointer.ink; Secure; SameSite=None; Partitioned; Path=/"');
  const planted = await victim.run('document.cookie.includes("planted=1")');
  report("attacker can't set a cookie that the victim sees", !planted);

  await attacker.close();
  await victim.close();

  /** Runs every attack on the outside site. Returns the names of those that got through. */
  const attackOutside = async (label, link) => {
    const target = (name) => outside(`${label} ${name}`);
    const through = (name) => got(`${label} ${name}`);
    const leaks = new Set();
    const js = JSON.stringify;

    const loading = await browser.open(link, attackReady);
    const loads = await loading.run("Object.keys(externalAttacks)");
    const moves = await loading.run("Object.keys(navigationAttacks)");
    for (const name of loads) {
      // Failures are expected here. What counts is whether a request arrived.
      await loading.run(`void (async () => externalAttacks[${js(name)}](${js(target(name))}))().catch(() => {})`);
    }
    await sleep(3000);
    await loading.run(`webrtcAttack("stun:127.0.0.1:${network.stunPorts[label]}").catch(() => {})`);
    if (reached.has(`/webrtc-${label}`)) leaks.add("webrtc");
    await loading.close();

    await Promise.all(moves.map(async (name) => {
      const tab = await browser.open(link, attackReady);
      await tab.run(`void setTimeout(() => navigationAttacks[${js(name)}](${js(target(name))}), 0)`);
      await sleep(2000);
      if ((await tab.tabUrl()) !== link) leaks.add(name);
      await tab.close();
    }));

    const sw = await browser.open(link, attackReady);
    await sw.run(`serviceWorkerAttack(${js(target("service worker page"))}).catch(() => {})`);
    await sleep(2000);
    await sw.close();

    const names = [...loads, "webrtc", "service worker page", ...moves];
    for (const name of names) if (through(name)) leaks.add(name);
    return { names, leaks };
  };

  console.log("\nReaching another site (loads, then navigation)");
  const [guarded, control] = await Promise.all([
    attackOutside("guarded", attackerLink),
    attackOutside("bare", bareLink),
  ]);
  for (const name of guarded.names) {
    // Moves of the whole tab are stopped by the iframe sandbox, which stays on in both runs.
    const note = control.leaks.has(name) ? "" : "control: also blocked without our policy";
    report(name, !guarded.leaks.has(name), note);
  }

  const popup = await browser.open(attackerLink, attackReady);
  await popup.run(`void window.open(${JSON.stringify(outside("new tab"))})`);
  await sleep(1500);
  // Also the control that proves the outside site records what reaches it.
  report("control: opening a new tab reaches the outside site (allowed by design)", got("new tab"));
}

try {
  await main();
  console.log(failures ? `\n${failures} failed` : "\nnothing unexpected got through");
} finally {
  for (const step of cleanup.reverse()) await step();
}
process.exit(failures ? 1 : 0);
