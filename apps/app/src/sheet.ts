/**
 * Turns the CSV of a sheet into an HTML table (DESIGN.md, "Formats").
 *
 * It reads CSV as in RFC 4180, and refuses what other programs would guess about, such as a quote
 * in the middle of a cell. A wrong guess moves values to the wrong column without anyone noticing.
 */
import { MAX_SHEET_CELLS, MAX_SHEET_ROWS } from "@postcard/shared";
import { escapeHtml } from "./page";
import type { Issue } from "./publish";

/** Most rows named in one answer. */
const MAX_ROW_ISSUES = 10;

type Row = { cells: string[]; start: number };

/** Returns null if the CSV has a problem, after adding it to `issues`. */
export function sheetToHtml(path: string, bytes: Uint8Array, issues: Issue[]): string | null {
  // Decoding leaves out a byte order mark. Unifying line breaks doesn't change the stored CSV.
  let text = new TextDecoder().decode(bytes);
  if (text.includes("\r")) text = text.replace(/\r\n?/g, "\n");
  const rows = readRows(text);
  if (typeof rows === "string") {
    issues.push({ path, message: rows });
    return null;
  }
  const [header, ...body] = rows;
  const problems = checkRows(text, header!, body);
  if (problems.length > 0) {
    issues.push(...problems.map((message) => ({ path, message })));
    return null;
  }

  const escape = /[&<]/.test(text) ? escapeHtml : (cell: string) => cell;
  const opening = header!.cells.map((_, column) => (isNumeric(body, column) ? ` class="n">` : ">"));
  const parts = [
    `<main class="sheet">\n<p>${body.length} ${body.length === 1 ? "row" : "rows"} <a href="${path}" download>Download CSV</a></p>\n`,
    `<div tabindex="0" role="region" aria-label="Table"><table><thead><tr>`,
    ...header!.cells.map((cell, column) => `<th scope="col"${opening[column]}${escape(cell)}</th>`),
    // The end tags of cells and rows are optional in HTML. Without them a page is about a third smaller.
    "</tr></thead><tbody>",
  ];
  for (const { cells } of body) {
    let row = "<tr>";
    for (let i = 0; i < cells.length; i++) row += `<td${opening[i]}${escape(cells[i]!)}`;
    parts.push(row);
  }
  parts.push("</tbody></table></div>\n</main>\n");
  return parts.join("");
}

/** Reads every row, or returns what is wrong with the first one that can't be read. */
function readRows(text: string): Row[] | string {
  let end = text.length;
  while (text[end - 1] === "\n") end--;
  if (end === 0) return "the sheet is empty. Its first row must be the header";
  const rows: Row[] = [];
  let at = 0;
  while (at <= end) {
    if (rows.length > MAX_SHEET_ROWS) return `the sheet has more than ${MAX_SHEET_ROWS} rows below the header, which is the limit`;
    const start = at;
    let lineEnd = text.indexOf("\n", at);
    if (lineEnd === -1) lineEnd = text.length;
    const line = text.slice(at, lineEnd);
    if (!line.includes('"')) {
      rows.push({ cells: line.split(","), start });
      at = lineEnd + 1;
      continue;
    }
    const row = readQuotedRow(text, at);
    if (typeof row === "string") return `${nameRow(text, rows.length, start)} ${row}`;
    rows.push({ cells: row.cells, start });
    at = row.end + 1;
  }
  return rows;
}

const UNQUOTED = /[^",\n]*/y;

/** Reads a row with quotes in it, which may be several lines long. `end` is where its line break is. */
function readQuotedRow(text: string, at: number): { cells: string[]; end: number } | string {
  const cells: string[] = [];
  for (;;) {
    let cell = "";
    if (text[at] === '"') {
      at++;
      for (;;) {
        const quote = text.indexOf('"', at);
        if (quote === -1) return "has a quote (\") that is never closed";
        const isEscaped = text[quote + 1] === '"';
        cell += text.slice(at, isEscaped ? quote + 1 : quote);
        at = quote + (isEscaped ? 2 : 1);
        if (!isEscaped) break;
      }
    } else {
      UNQUOTED.lastIndex = at;
      cell = UNQUOTED.exec(text)![0];
      at += cell.length;
    }
    cells.push(cell);
    if (at >= text.length || text[at] === "\n") return { cells, end: at };
    if (text[at] !== ",") {
      return `has a quote (") in the wrong place, in cell ${cells.length}. Put quotes around the whole cell, with no spaces outside them, and write each quote inside it twice ("")`;
    }
    at++;
  }
}

/** Counts from 1 with the header, like spreadsheet programs. Cells with line breaks make the line differ. */
function nameRow(text: string, index: number, start: number): string {
  const line = text.slice(0, start).split("\n").length;
  return line === index + 1 ? `row ${line}` : `row ${index + 1} (line ${line})`;
}

function checkRows(text: string, header: Row, body: Row[]): string[] {
  const count = (n: number) => `${n} ${n === 1 ? "cell" : "cells"}`;
  const width = header.cells.length;
  const problems: string[] = [];
  let wrong = 0;
  for (const [i, { cells, start }] of body.entries()) {
    if (cells.length === width || ++wrong > MAX_ROW_ISSUES) continue;
    problems.push(
      cells.length === 1 && cells[0] === ""
        ? `${nameRow(text, i + 1, start)} is blank. Remove it`
        : `${nameRow(text, i + 1, start)} has ${count(cells.length)}, but the header has ${width}. Put quotes around a cell that contains a comma`,
    );
  }
  if (wrong > MAX_ROW_ISSUES) problems.push(`and ${wrong - MAX_ROW_ISSUES} more rows like these`);
  const total = width * (body.length + 1);
  if (wrong === 0 && total > MAX_SHEET_CELLS) {
    problems.push(`the sheet has ${total} cells. The limit is ${MAX_SHEET_CELLS}, so leave out some rows or columns`);
  }
  return problems;
}

/** A number, which may have a sign, a currency, commas between thousands, and a percent sign. Not "007", which is a code. */
const NUMBER = /^\s*[-+\u2212]?[$€£¥]?(?:\d{1,3}(?:,\d{3})+|0|[1-9]\d*|(?=\.\d))(?:\.\d+)?(?:e[-+]?\d+)?\s?%?\s*$/i;
/** Stands for "no value" in a column of numbers. */
const NO_NUMBER = /^\s*(?:[-–—]|n\/?a)?\s*$/i;

/** If a column is sorted as numbers, and aligned right. sheet.js looks at the class that this leads to. */
function isNumeric(rows: Row[], column: number): boolean {
  let found = false;
  for (const { cells } of rows) {
    const cell = cells[column]!;
    if (NUMBER.test(cell)) found = true;
    else if (!NO_NUMBER.test(cell)) return false;
  }
  return found;
}
