#!/usr/bin/env node
/**
 * The Postcard command line. It is an MCP client: each command is a tool that the server lists, with
 * the server's own descriptions, checks and answers. So it can't get out of step with MCP.
 */
import { createInterface } from "node:readline/promises";
import { Client, StreamableHTTPClientTransport, type CallToolResult, type Tool } from "@modelcontextprotocol/client";
import { fileInputOf, kebab, parseToolArgs, toolHelp, usage, UsageError } from "./args.ts";
import { readLocalFiles, toFileInputs, type Upload } from "./files.ts";
import { authProvider, login, logout, renewTokens } from "./login.ts";

const HELP = `Usage: postcard <command> [options]

  login     Sign in with your browser
  logout    Forget the sign-in on this computer
`;

export type Io = {
  connect: () => Promise<Client>;
  out: (text: string) => void;
  err: (text: string) => void;
  /** Asks a yes or no question. Null if there is nobody to ask. */
  confirm: ((question: string) => Promise<boolean>) | null;
};

/** Runs one tool command. Returns the exit code. */
export async function runTool(argv: string[], io: Io): Promise<number> {
  const [command, ...rest] = argv;
  const client = await io.connect();
  try {
    const { tools } = await client.listTools();
    if (command === undefined) {
      const width = Math.max(...tools.map(({ name }) => name.length)) + 2;
      const lines = tools.map((tool) => `  ${kebab(tool.name).padEnd(width)}${tool.title ?? ""}`);
      io.out(`${HELP}\n${lines.join("\n")}\n\nFor one command's options: postcard <command> --help\n`);
      return 0;
    }
    const tool = tools.find(({ name }) => kebab(name) === kebab(command));
    if (!tool) throw new UsageError(`No such command: ${command}. To see them all, run: postcard --help`);
    return await callTool(client, tool, rest, io);
  } finally {
    await client.close();
  }
}

async function callTool(client: Client, tool: Tool, argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseToolArgs(tool, argv);
  } catch (err) {
    if (err instanceof UsageError) err.message += `\nUsage: ${usage(tool)}\nMore: postcard ${kebab(tool.name)} --help`;
    throw err;
  }
  const { input, localFiles, yes, help } = parsed;
  if (help) {
    io.out(`${toolHelp(tool)}\n`);
    return 0;
  }

  if (tool.annotations?.destructiveHint && !yes) {
    if (!io.confirm) throw new UsageError(`${kebab(tool.name)} asks before it runs, and there is nobody to ask. To run it anyway, add --yes`);
    if (!(await io.confirm(`${tool.title ?? tool.name}: ${Object.values(input).join(" ")}\nContinue? [y/N] `))) {
      io.err("Nothing changed.\n");
      return 1;
    }
  }

  const fileInput = fileInputOf(tool);
  if (fileInput && localFiles.length > 0) {
    const files = await readLocalFiles(localFiles, (message) => io.err(`${message}\n`));
    const sent = await toFileInputs(files, async (requested) => {
      const result = await client.callTool({ name: "request_upload", arguments: { files: requested } });
      if (result.isError) throw new Error(textsOf(result).join("\n"));
      return (result.structuredContent as { uploads: Upload[] }).uploads;
    });
    input[fileInput] = [...((input[fileInput] as unknown[] | undefined) ?? []), ...sent];
  }

  const result = await client.callTool({ name: tool.name, arguments: input });
  print(result, io);
  return result.isError ? 1 : 0;
}

const textsOf = (result: CallToolResult) => result.content.flatMap((block) => (block.type === "text" ? [block.text] : []));

function print(result: CallToolResult, io: Io) {
  const texts = textsOf(result);
  if (result.isError) return io.err(`${texts.join("\n")}\n`);
  if (result.structuredContent) return io.out(`${JSON.stringify(result.structuredContent, null, 2)}\n`);
  // A file comes as its details, then its text. Only the exact text goes to stdout, so that it can be saved with >.
  if (texts.length > 1) {
    io.err(`${texts.slice(0, -1).map(pretty).join("\n")}\n`);
    return io.out(texts.at(-1)!);
  }
  io.out(`${pretty(texts[0] ?? "")}\n`);
}

function pretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

async function main(argv: string[]): Promise<number> {
  const server = new URL("/mcp", process.env.POSTCARD_URL || "https://usepostcard.app");
  const io: Io = {
    connect: async () => {
      await renewTokens(server);
      const client = new Client({ name: "postcard-cli", version: "0.1.0" });
      await client.connect(new StreamableHTTPClientTransport(server, { authProvider: authProvider(server) }));
      return client;
    },
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
    confirm: process.stdin.isTTY ? ask : null,
  };

  const [command] = argv;
  if (command === "login") {
    await login(server, (message) => io.err(`${message}\n`));
    return runTool(["whoami"], io);
  }
  if (command === "logout") {
    io.err(logout(server) ? "Signed out.\n" : "You weren't signed in.\n");
    return 0;
  }
  if (command === undefined || command === "help" || command === "--help" || command === "-h") {
    try {
      return await runTool([], io);
    } catch (err) {
      io.out(`${HELP}\nThe other commands come from the server, which couldn't be asked: ${describe(err)}\n`);
      return 0;
    }
  }
  return runTool(argv, io);
}

/** fetch only says "fetch failed". Why is in the cause. */
function describe(err: unknown): string {
  const { message, cause } = err as Error & { cause?: NodeJS.ErrnoException };
  const reason = cause?.message || cause?.code;
  return reason ? `${message}: ${reason}` : message;
}

async function ask(question: string): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await prompt.question(question)).trim());
  } finally {
    prompt.close();
  }
}

if (import.meta.main) {
  // The reader stopped early, such as `postcard read ... | head`.
  process.stdout.on("error", (err: NodeJS.ErrnoException) => process.exit(err.code === "EPIPE" ? 0 : 1));
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${describe(err)}\n`);
    process.exitCode = 1;
  }
}
