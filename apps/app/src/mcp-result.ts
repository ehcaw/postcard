/** Answers that the MCP tools share. */

/** Logs unexpected errors and hides them. The SDK would send their text to the client. */
export async function guard<T>(tool: string, message: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (err) {
    console.error(`${tool} failed`, err);
    return failure(message);
  }
}

export const text = (value: string) => ({ type: "text" as const, text: value });

export const failure = (message: string) => ({ content: [text(message)], isError: true });

/** For a tool with an output schema. */
export const success = <T extends Record<string, unknown>>(output: T) => ({
  content: [text(JSON.stringify(output))],
  structuredContent: output,
});

export const noArtifact = () => failure("No artifact has that ID. Use list to find it.");

export const badEmail = () =>
  failure("Nothing changed. That isn't an email address. Give one address, such as ada@example.com.");
