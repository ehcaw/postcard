import { MAX_SHEET_CELLS, MAX_SHEET_ROWS, blobKey, manifestKey, type Manifest } from "@postcard/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { publish, type PublishFile, type PublishResult } from "../src/publish";
import { sheetToHtml } from "../src/sheet";
import { connect } from "./mcp-client";
import { owner } from "./users";

const storage = { DB: env.DB, FILES: env.FILES };
type Ok = Extract<PublishResult, { ok: true }>;

function read(csv: string | Uint8Array) {
  const issues: { message: string }[] = [];
  const bytes = typeof csv === "string" ? new TextEncoder().encode(csv) : csv;
  return { html: sheetToHtml("index.csv", bytes, issues), problems: issues.map((issue) => issue.message) };
}

/** The table's rows, each cell as its HTML. A cell in a column of numbers starts with "#". */
function table(csv: string | Uint8Array): string[][] {
  const { html, problems } = read(csv);
  expect(problems).toEqual([]);
  return [...html!.matchAll(/<tr>([^]*?)(?=<tr>|<\/tr>|<\/tbody>)/g)].map(([, row]) =>
    row!.split(/<t[hd]/).slice(1).map((cell) => (cell.includes('class="n"') ? "#" : "") + cell.replace(/^[^>]*>/, "").replace("</th>", "")),
  );
}

const problem = (csv: string) => read(csv).problems.join("\n");

describe("reading CSV", () => {
  it("reads quotes, commas and line breaks inside cells", () => {
    expect(table('a,b\n"x, y","say ""hi"""\n"two\nlines",\n"",z\n')).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["two\nlines", ""], ["", "z"]]);
    expect(table('"a","b"\n"""",c')).toEqual([["a", "b"], ['"', "c"]]);
  });

  it("reads a byte order mark, every kind of line break, and a missing or repeated last one", () => {
    const expected = [["a", "b"], ["x", "y"], ["z", "w"]];
    for (const csv of ["\ufeffa,b\r\nx,y\r\nz,w\r\n", '\ufeff"a",b\nx,y\nz,w', "a,b\rx,y\rz,w\r", "a,b\nx,y\nz,w\n\n\n"]) {
      expect(table(csv)).toEqual(expected);
    }
  });

  it("escapes cells, also in the header, and leaves formulas as text", () => {
    expect(table('<b>,&amp;\n<script>alert(1)</script>,"</td><img src=x>"\n=1+1,&')).toEqual([
      ["&lt;b&gt;", "&amp;amp;"],
      ["&lt;script&gt;alert(1)&lt;/script&gt;", "&lt;/td&gt;&lt;img src=x&gt;"],
      ["=1+1", "&amp;"],
    ]);
  });

  it("reads a sheet with only a header, and one with a single column and blank cells", () => {
    expect(table("a,b")).toEqual([["a", "b"]]);
    expect(table("a\nx\n\ny")).toEqual([["a"], ["x"], [""], ["y"]]);
  });

  it("finds the columns of numbers", () => {
    const isNumeric = (...cells: string[]) => table(["h", ...cells.map((cell) => `"${cell}"`)].join("\n"))[0]![0] === "#h";
    expect(isNumeric("1", "-2.5", "+3", "\u22124", "1,234,567.8", "$1,200", "-€5", "12%", "12 %", ".5", "1e6", "0", "0.1")).toBe(true);
    expect(isNumeric("1", "", "-", "n/a", "N/A", " 7 ")).toBe(true);
    for (const text of ["x", "007", "2026-01-31", "1,23", "1.2.3", "$", "%", "5kg", "."]) expect(isNumeric("1", text), text).toBe(false);
    expect(isNumeric("", "-")).toBe(false);
  });
});

describe("CSV with problems", () => {
  it("names each row with the wrong number of cells, counting the header as row 1", () => {
    expect(problem("a,b\n1,2\n1,2,3\n1\n\n1,2")).toBe(
      [
        "row 3 has 3 cells, but the header has 2. Put quotes around a cell that contains a comma",
        "row 4 has 1 cell, but the header has 2. Put quotes around a cell that contains a comma",
        "row 5 is blank. Remove it",
      ].join("\n"),
    );
    expect(read(`a,b${"\nx".repeat(30)}`).problems).toHaveLength(11);
    expect(problem(`a,b${"\nx".repeat(30)}`)).toContain("and 20 more rows like these");
  });

  it("names the line too, if line breaks in cells make it differ", () => {
    expect(problem('a,b\n"1\n2\n3",x\ny')).toContain("row 3 (line 5) has 1 cell");
  });

  it("names the row with a quote in the wrong place, or one that is never closed", () => {
    expect(problem('a,b\nx,y\n"z,w\n1,2')).toBe('row 3 has a quote (") that is never closed');
    expect(problem('a,b\nx,5" pipe')).toContain('row 2 has a quote (") in the wrong place, in cell 2');
    expect(problem('a,b\nx, "y"')).toContain("row 2 has a quote");
    expect(problem('a,b\n"x"y,z')).toContain("in cell 1");
  });

  it("refuses an empty sheet, and one that is too large", () => {
    for (const csv of ["", "\n\n", "\ufeff"]) expect(problem(csv)).toContain("the sheet is empty");
    expect(problem(`a${"\nx".repeat(MAX_SHEET_ROWS)}`)).toBe("");
    expect(problem(`a${"\nx".repeat(MAX_SHEET_ROWS + 1)}`)).toContain(`more than ${MAX_SHEET_ROWS} rows`);
    const wide = ",".repeat(MAX_SHEET_CELLS / 1000 - 1);
    expect(problem(Array(1000).fill(wide).join("\n") + "\n" + wide)).toContain(`The limit is ${MAX_SHEET_CELLS}`);
  });

  it("is fast with many quotes and no commas", () => {
    const start = performance.now();
    problem(`a${'\n"x"'.repeat(MAX_SHEET_ROWS)}`);
    problem(`a\n"${'""'.repeat(400_000)}`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

const csv = (content: PublishFile["content"], path = "index.csv"): PublishFile => ({ path, content, contentType: "text/csv; charset=utf-8" });
const create = (files: PublishFile[]) => publish(storage, owner, { title: "T", format: "sheet", files });

function expectOk(result: PublishResult): Ok {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result;
}

function messages(result: PublishResult): string {
  if (result.ok || result.error !== "invalid") throw new Error(`expected issues: ${JSON.stringify(result)}`);
  return result.issues.map(({ path, message }) => `${path}: ${message}`).join("\n");
}

async function filesOf({ contentId, versionId }: Ok) {
  const { files: manifest } = await (await env.FILES.get(manifestKey(contentId, versionId)))!.json<Manifest>();
  return { manifest, text: async (path: string) => (await env.FILES.get(blobKey(contentId, manifest[path]!.hash)))!.text() };
}

describe("sheet artifacts", () => {
  it("stores the page, its CSS and its script, and renders again when one cell changes", async () => {
    const first = expectOk(await create([csv("Item,Cost\r\nTea,3\r\nCake,5\r\n")]));
    const files = await filesOf(first);
    expect(Object.keys(files.manifest).sort()).toEqual(["_theme/sheet.css", "_theme/sheet.js", "index.csv", "index.html"]);
    expect(files.manifest["index.html"]!.source).toBe("index.csv");
    expect(await files.text("index.csv")).toBe("Item,Cost\r\nTea,3\r\nCake,5\r\n"); // Downloaded as it was sent.
    expect(await files.text("index.html")).toMatch(/theme\.css">\n<link rel="stylesheet" href="_theme\/sheet\.css">\n<script defer src="_theme\/sheet\.js"><\/script>/);

    const change = (oldText: string, newText: string) =>
      publish(storage, owner, { artifactId: first.artifactId, baseVersionId: first.versionId, edits: [{ path: "index.csv", oldText, newText }] });
    expect(messages(await change("Cake,5", "Cake,5,6"))).toContain("index.csv: row 3 has 3 cells");
    const second = await filesOf(expectOk(await change("Cake,5", "Cake,6")));
    expect(await second.text("index.html")).toContain(`<td>Cake<td class="n">6`);
  });

  it("has one CSV, and refuses hand-written pages and uploads of the CSV", async () => {
    expect(messages(await create([csv("x", "a.txt")]))).toContain("every version needs index.csv");
    const issues = messages(await create([csv("x"), csv("x", "b.csv"), csv("x", "INDEX.CSV"), csv("x", "index.html")]));
    expect(issues).toMatch(/b\.csv: a sheet artifact has one \.csv file, index\.csv/);
    expect(issues).toMatch(/INDEX\.CSV: a sheet artifact has one/);
    expect(issues).toMatch(/index\.html: a sheet artifact can't have its own HTML files\. Send index\.csv/);
    expect(messages(await create([csv({ uploadId: "x" })]))).toContain("the CSV of a sheet can't be uploaded");
  });

  it("works through the tools, without warnings about text in cells", async () => {
    const client = await connect({ versionNegotiation: { mode: "legacy" } });
    const files = [{ path: "index.csv", content: 'Link\n"<script src=""https://x.test/a.js""></script>"' }];
    const created = await client.callTool({ name: "create", arguments: { title: "Sheet", format: "sheet", files } });
    expect(created.structuredContent).toMatchObject({ warnings: [] });
  });
});
