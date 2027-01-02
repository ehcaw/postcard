import { describe, expect, it } from "vitest";
import { editorScriptUrl } from "../src/editor-script";

describe("editor script", () => {
  it("is named by its hash, under /_editor/", () => {
    expect(editorScriptUrl()).toMatch(/^\/_editor\/editor-[A-Z0-9]+\.js$/);
  });
});
