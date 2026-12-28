/**
 * Runs the slow first pass of our code while the Worker starts, instead of in someone's request.
 *
 * Code is several times slower the first time it runs, and most MCP calls reach a Worker
 * instance that has hardly run it. Cloudflare limits startup time separately from each
 * request's CPU time (DESIGN.md, "CPU time").
 *
 * No I/O, timers or random values are allowed at startup, so the server gets its messages
 * directly instead of in a Request, and nothing is published.
 */
import { classifyInboundRequest, InMemoryTransport, type JSONRPCMessage } from "@modelcontextprotocol/server";
import { buildServer } from "./mcp";
import { renderFiles } from "./render";

/** A database that holds one made-up artifact. */
function fakeEnv(): Env {
  const row = { id: "", title: "", format: "html", visibility: "private", versionId: "", createdAt: 0 };
  const statement = { bind: () => statement, all: async () => ({ results: [row] }) };
  return { DB: { prepare: () => statement } } as unknown as Env;
}

const MESSAGES = [
  { method: "tools/list", params: {} },
  { method: "tools/call", params: { name: "list", arguments: {} } },
];

/** Newer clients send this with every message. */
const MODERN_VERSION = "2026-07-28";
const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
  "io.modelcontextprotocol/clientInfo": { name: "warm-up", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

/** Answers a tool list and a tool call. Returns the answers. */
export async function warmUpMcp(): Promise<JSONRPCMessage[]> {
  const server = buildServer(fakeEnv(), { id: "", workspaceId: "", canCreate: false, isAdmin: false });
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  const answers: JSONRPCMessage[] = [];
  const done = new Promise<void>((resolve) => {
    client.onmessage = (message) => {
      if (answers.push(message) === MESSAGES.length) resolve();
    };
  });
  for (const [id, { method, params }] of MESSAGES.entries()) {
    const message = { jsonrpc: "2.0" as const, id, method, params };
    // Which protocol version is this for? The SDK works that out from the HTTP request.
    classifyInboundRequest({ httpMethod: "POST", body: message });
    classifyInboundRequest({
      httpMethod: "POST",
      protocolVersionHeader: MODERN_VERSION,
      mcpMethodHeader: method,
      body: { ...message, params: { ...params, _meta: MODERN_META } },
    });
    await client.send(message);
  }
  await done;
  await server.close();
  return answers;
}

/** Has each thing that render.ts treats specially. */
const MARKDOWN = `# Title

Text with **bold**, \`code\` and links: [page](other.md), [site](https://example.com), <https://example.com>.

## Title

- [ ] task
- item

| a | b |
| :- | -: |
| 1 | \`x \\| y\` |

\`\`\`js
code
\`\`\`
`;

export function warmUpMarkdown() {
  return renderFiles("markdown", [{ path: "index.md", bytes: new TextEncoder().encode(MARKDOWN) }], []);
}

/** Has a quoted cell, a number, and something to escape. */
const CSV = `Name,Count\n"a ""b"", c",1\n<d>,"2"\n`;

export function warmUpSheet() {
  return renderFiles("sheet", [{ path: "index.csv", bytes: new TextEncoder().encode(CSV) }], []);
}

/** Never throws: without a warm-up the first requests are slower, and that's all. */
export async function warmUp(): Promise<void> {
  try {
    warmUpMarkdown();
    warmUpSheet();
    await warmUpMcp();
  } catch (err) {
    console.error("warm-up failed", err);
  }
}
