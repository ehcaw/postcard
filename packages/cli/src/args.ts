/**
 * Turns a tool's input schema, as the server sends it, into command-line arguments. Nothing here
 * knows about a particular tool, so a tool that is added or changed on the server needs no change here.
 */
import { parseArgs } from "node:util";
import type { Tool } from "@modelcontextprotocol/client";

type Property = {
  type?: string;
  description?: string;
  enum?: unknown[];
  items?: Property;
  properties?: Record<string, Property>;
};

export class UsageError extends Error {}

export const kebab = (name: string) => name.replaceAll("_", "-");

const propertiesOf = (tool: Tool) => Object.entries((tool.inputSchema.properties ?? {}) as Record<string, Property>);
const isRequired = (tool: Tool, name: string) => tool.inputSchema.required?.includes(name) ?? false;
const isScalar = ({ type }: Property) => type === "string" || type === "number" || type === "integer";
const isStringList = ({ type, items }: Property) => type === "array" && items?.type === "string";

/** Required plain values can be given in order, without their flag. */
const positionalsOf = (tool: Tool) =>
  propertiesOf(tool)
    .filter(([name, property]) => isRequired(tool, name) && isScalar(property))
    .map(([name]) => name);

/** The input that takes a list of files to publish, if the tool has one. Local files can be given for it. */
export const fileInputOf = (tool: Tool) =>
  propertiesOf(tool).find(([, { items }]) => ["path", "content", "upload_id"].every((key) => items?.properties?.[key]))?.[0];

export type Parsed = {
  input: Record<string, unknown>;
  /** Local files and folders, for fileInputOf(tool). */
  localFiles: string[];
  yes: boolean;
  help: boolean;
};

export function parseToolArgs(tool: Tool, argv: string[]): Parsed {
  const properties = propertiesOf(tool);
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        ...Object.fromEntries(
          properties.map(([name, property]) => [
            kebab(name),
            { type: property.type === "boolean" ? ("boolean" as const) : ("string" as const), multiple: isStringList(property) },
          ]),
        ),
        yes: { type: "boolean", short: "y" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    throw new UsageError((err as Error).message);
  }

  const values = parsed.values as Record<string, string | boolean | string[] | undefined>;
  const input: Record<string, unknown> = {};
  for (const [name, property] of properties) {
    const value = values[kebab(name)];
    if (value !== undefined) input[name] = typeof value === "string" ? convert(name, property, value) : value;
  }

  const rest = [...parsed.positionals];
  for (const name of positionalsOf(tool)) {
    if (input[name] !== undefined || rest.length === 0) continue;
    input[name] = convert(name, Object.fromEntries(properties)[name]!, rest.shift()!);
  }

  const help = values.help === true;
  const fileInput = fileInputOf(tool);
  if (!help) {
    if (rest.length > 0 && !fileInput) throw new UsageError(`Unexpected argument: ${rest[0]}`);
    for (const [name, property] of properties) {
      if (!isRequired(tool, name) || input[name] !== undefined) continue;
      if (name !== fileInput) throw new UsageError(`Missing ${isScalar(property) ? `<${kebab(name)}>` : `--${kebab(name)}`}`);
      if (rest.length === 0) throw new UsageError("Give at least one file or folder");
    }
  }
  return { input, localFiles: rest, yes: values.yes === true, help };
}

/** Checks only what is needed to send the value. The server checks the rest, and explains it better. */
function convert(name: string, { type }: Property, value: string): unknown {
  if (type === "string") return value;
  if (type === "number" || type === "integer") {
    if (value.trim() === "" || Number.isNaN(Number(value))) throw new UsageError(`--${kebab(name)} must be a number`);
    return Number(value);
  }
  try {
    return JSON.parse(value);
  } catch {
    throw new UsageError(`--${kebab(name)} must be JSON`);
  }
}

export function usage(tool: Tool): string {
  const words = ["postcard", kebab(tool.name), ...positionalsOf(tool).map((name) => `<${kebab(name)}>`)];
  const fileInput = fileInputOf(tool);
  if (fileInput) words.push(isRequired(tool, fileInput) ? "<file|folder>..." : "[file|folder]...");
  return [...words, "[options]"].join(" ");
}

export function toolHelp(tool: Tool): string {
  const options = propertiesOf(tool).map(([name, property]) => {
    const value = property.enum
      ? property.enum.join("|")
      : isStringList(property)
        ? "text, can be repeated"
        : isScalar(property)
          ? property.type
          : "json";
    const flag = property.type === "boolean" ? `--${kebab(name)}` : `--${kebab(name)} <${value}>`;
    const description = property.description ?? (value === "json" ? `JSON: ${jsonShape(property)}` : "");
    return `  ${flag}${description && `\n      ${description}`}`;
  });
  if (tool.annotations?.destructiveHint) options.push("  -y, --yes\n      Don't ask first");
  const files = fileInputOf(tool)
    ? "\n\nFiles: a file is published under its own name, and a folder as its contents, without hidden files. " +
      "To choose the path, use published/path.css=local.css. Files that aren't text are uploaded for you."
    : "";
  return `Usage: ${usage(tool)}${files}\n\nOptions:\n${options.join("\n") || "  none"}\n\n${tool.description ?? ""}`;
}

function jsonShape(property: Property): string {
  if (property.type === "array") return `[${property.items ? jsonShape(property.items) : ""}, ...]`;
  if (!property.properties) return property.type ?? "any";
  return `{${Object.entries(property.properties).map(([name, value]) => `"${name}": ${jsonShape(value)}`).join(", ")}}`;
}
