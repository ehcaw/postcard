/**
 * The MCP server at /mcp (DESIGN.md, "MCP tools").
 *
 * Stateless: every request carries the bearer secret and gets a fresh server
 * instance. The SDK's handler checks neither credentials nor Origin, so both
 * are checked here first. /mcp is outside Cloudflare Access, which makes the
 * secret its only guard until milestone 3.
 */
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { APP_ORIGIN, json, MAX_TEXT_BYTES_PER_CALL } from "@shard/shared";
import * as z from "zod/v4";
import { textContentType } from "./content-type";
import { FORMATS, publish, type Issue, type PublishFile } from "./publish";

/** A shorter secret is treated as a setup mistake. The docs generate 64 characters. */
const MIN_SECRET_LENGTH = 32;

/** Room for the text limit after JSON escaping. publish() enforces the real limit. */
const MAX_BODY_BYTES = 4 * MAX_TEXT_BYTES_PER_CALL;

export async function handleMcp(request: Request, env: Env): Promise<Response> {
  // MCP clients don't send Origin. A browser page on another site does.
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== APP_ORIGIN) return json({ error: "origin not allowed" }, { status: 403 });

  if (!env.MCP_SECRET || env.MCP_SECRET.length < MIN_SECRET_LENGTH) {
    console.error(`MCP_SECRET must be set, with at least ${MIN_SECRET_LENGTH} characters`);
    return json({ error: "MCP is not configured" }, { status: 503 });
  }
  if (!(await hasSecret(request, env.MCP_SECRET))) {
    return json({ error: "missing or wrong bearer secret" }, { status: 401, headers: { "www-authenticate": "Bearer" } });
  }

  const handler = createMcpHandler(() => buildServer(env), {
    responseMode: "json",
    maxRequestBodySize: MAX_BODY_BYTES,
    onerror: (err) => console.error("mcp", err),
  });
  return handler.fetch(request);
}

async function hasSecret(request: Request, secret: string): Promise<boolean> {
  const given = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!given) return false;
  // Hashing gives equal lengths, which timingSafeEqual needs, and hides the secret's length.
  const digest = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const [a, b] = await Promise.all([digest(given), digest(secret)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

const CREATE_DESCRIPTION = `Publish a web page, or a small multi-file site, and get a link to it.

Rules for the files:
- index.html is required. It is the page that opens.
- No internet access. Scripts, styles, fonts, images and fetch calls to other sites are blocked, so CDNs and web fonts don't work. Put everything in the files, inline or separate.
- Use relative paths between files, such as "css/site.css". Paths starting with "/" don't work.
- Links to other sites work only if they open in a new tab: <a href="..." target="_blank">.
- Files are text. For images, use SVG or data: URIs.
- At most 1 MB of text in total.

Artifacts are private: only the owner can open the link, after signing in.`;

const createInput = z.object({
  title: z.string().describe("Shown above the page and in the browser tab"),
  format: z.enum(FORMATS).default("html"),
  files: z
    .array(
      z.object({
        path: z.string().describe('Relative path, such as "index.html" or "css/site.css"'),
        content: z.string().describe("The whole file, as text"),
      }),
    )
    .min(1),
});

const createOutput = z.object({
  id: z.string(),
  url: z.string(),
  version: z.string().describe("ID of the published version"),
  warnings: z.array(z.string()),
});

function buildServer(env: Env): McpServer {
  const server = new McpServer({ name: "shard", version: "0.1.0" });
  server.registerTool(
    "create",
    {
      title: "Create artifact",
      description: CREATE_DESCRIPTION,
      inputSchema: createInput,
      outputSchema: createOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        return await create(env, input);
      } catch (err) {
        // The SDK would send the error's text to the client.
        console.error("create failed", err);
        return failure("Publishing failed because of a server problem. Nothing was published. Try again.");
      }
    },
  );
  return server;
}

const failure = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

const formatIssue = ({ path, message }: Issue) => (path === undefined ? `- ${message}` : `- ${path}: ${message}`);

async function create(env: Env, input: z.output<typeof createInput>) {
  const issues: Issue[] = [];
  const files: PublishFile[] = [];
  for (const { path, content } of input.files) {
    const contentType = textContentType(path);
    if (contentType) files.push({ path, content, contentType });
    else issues.push({ path, message: "only text files can be published. For images, use SVG or a data: URI" });
  }
  if (issues.length === 0) {
    const result = await publish({ DB: env.DB, FILES: env.FILES }, { title: input.title, format: input.format, files });
    if (result.ok) {
      const url = `${APP_ORIGIN}/a/${result.artifactId}`;
      // Ticket 10 fills in the warnings.
      const output = { id: result.artifactId, url, version: result.versionId, warnings: [] as string[] };
      return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output };
    }
    if (result.error !== "invalid") throw new Error(`unexpected create result: ${result.error}`);
    issues.push(...result.issues);
  }
  return failure(`Nothing was published. Fix these and try again:\n${issues.map(formatIssue).join("\n")}`);
}
