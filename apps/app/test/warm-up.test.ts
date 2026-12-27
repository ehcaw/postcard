import { expect, it, vi } from "vitest";
import { warmUp, warmUpMarkdown, warmUpMcp, warmUpSheet } from "../src/warm-up";

// warmUp() hides errors, so a warm-up that stopped working would only show up as slower requests.
it("gets a real answer to each message", async () => {
  const answers = await warmUpMcp();
  expect(answers).toHaveLength(2);
  expect(answers).toContainEqual(
    expect.objectContaining({ result: expect.objectContaining({ tools: expect.arrayContaining([expect.anything()]) }) }),
  );
  const call = answers.find((answer) => "result" in answer && "content" in answer.result);
  expect(call).toMatchObject({ result: { structuredContent: { artifacts: [{ format: "html" }] } } });
});

it("renders its Markdown", () => {
  const [page] = warmUpMarkdown();
  expect(page!.content).toContain('<h2 id="title-1">');
  expect(page!.content).toContain('<a href="other.html">');
  expect(page!.content).toContain('type="checkbox"');
  expect(page!.content).toContain("<code>x | y</code>");
});

it("renders its CSV", () => {
  expect(warmUpSheet()[0]!.content).toContain(`<tr><td>a &quot;b&quot;, c<td class="n">1<tr><td>&lt;d&gt;<td class="n">2`);
});

it("reports no error", async () => {
  const error = vi.spyOn(console, "error");
  await warmUp();
  expect(error).not.toHaveBeenCalled();
  error.mockRestore();
});
