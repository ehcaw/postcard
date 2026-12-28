import type { Tool } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { parseToolArgs, toolHelp, usage } from "../src/args.ts";

const tool: Tool = {
  name: "do_thing",
  description: "Does it.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string" },
      base_version: { type: "string", description: "The live one" },
      count: { type: "integer" },
      quiet: { type: "boolean" },
      kind: { type: "string", enum: ["a", "b"] },
      delete_paths: { type: "array", items: { type: "string" } },
      edits: { type: "array", items: { type: "object", properties: { path: { type: "string" } } } },
    },
    required: ["id", "base_version"],
  },
};
const publish: Tool = {
  name: "publish",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string" },
      files: {
        type: "array",
        items: {
          type: "object",
          properties: { path: { type: "string" }, content: { type: "string" }, upload_id: { type: "string" } },
        },
      },
    },
    required: ["title", "files"],
  },
};

describe("parseToolArgs", () => {
  it("takes required values in order, and the rest as flags", () => {
    const argv = ["x1", "v1", "--count", "3", "--quiet", "--delete-paths", "a", "--delete-paths", "b", "--edits", '[{"path":"p"}]'];
    expect(parseToolArgs(tool, argv).input).toEqual({
      id: "x1", base_version: "v1", count: 3, quiet: true, delete_paths: ["a", "b"], edits: [{ path: "p" }],
    });
  });

  it("fills in what the flags left out", () => {
    expect(parseToolArgs(tool, ["v1", "--id", "x1"]).input).toEqual({ id: "x1", base_version: "v1" });
  });

  it.each([
    [["x1"], "Missing <base-version>"],
    [["x1", "v1", "more"], "Unexpected argument: more"],
    [["x1", "v1", "--count", "many"], "--count must be a number"],
    [["x1", "v1", "--edits", "nope"], "--edits must be JSON"],
    [["x1", "v1", "--nope"], "nope"],
  ])("refuses %j", (argv, message) => {
    expect(() => parseToolArgs(tool, argv)).toThrow(message);
  });

  it("takes local files for a tool that publishes files", () => {
    expect(parseToolArgs(publish, ["Title", "site", "a=b"])).toMatchObject({ input: { title: "Title" }, localFiles: ["site", "a=b"] });
    expect(() => parseToolArgs(publish, ["Title"])).toThrow("Give at least one file or folder");
  });
});

it("writes help from the schema", () => {
  expect(usage(tool)).toBe("postcard do-thing <id> <base-version> [options]");
  expect(usage(publish)).toBe("postcard publish <title> <file|folder>... [options]");
  const help = toolHelp(tool);
  for (const part of ["--base-version <string>\n      The live one", "--kind <a|b>", '[{"path": string}, ...]', "Does it."]) {
    expect(help).toContain(part);
  }
});
