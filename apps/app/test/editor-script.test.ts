import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { editorScriptUrl } from "../src/editor-script";

describe("editor script", () => {
  it("serves the bundle with the current hash, cached for a year", async () => {
    const url = await editorScriptUrl();
    expect(url).toMatch(/^\/_editor\/editor\.js\?v=[A-Za-z0-9]{16}$/);
    const res = await exports.default.fetch(`https://usepostcard.app${url}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("serves a missing or old hash for a minute", async () => {
    for (const path of ["/_editor/editor.js", "/_editor/editor.js?v=old"]) {
      const res = await exports.default.fetch(`https://usepostcard.app${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    }
  });

  it("is minified and under 1 MB", async () => {
    const res = await exports.default.fetch(`https://usepostcard.app${await editorScriptUrl()}`);
    const script = await res.text();
    expect(script.length).toBeLessThan(1_000_000);
    expect(script).toContain("CodeMirror");
  });
});
