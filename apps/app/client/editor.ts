/** The editor page's browser script (ticket 51; DESIGN.md, "Editing together"). Ticket 52 builds the real page on it. */
import { defaultKeymap } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import YProvider from "y-partyserver/provider";
import * as Y from "yjs";

// Listed by hand instead of basicSetup (from the codemirror package), which brings CodeMirror's own undo history. Undo and redo come from the
// Yjs UndoManager instead, so they only revert this person's own edits.
const extensions = [
  lineNumbers(),
  highlightActiveLineGutter(),
  highlightSpecialChars(),
  drawSelection(),
  dropCursor(),
  EditorState.allowMultipleSelections.of(true),
  rectangularSelection(),
  highlightActiveLine(),
  // The Yjs keymap comes first, so its undo wins. defaultKeymap has no undo of its own.
  keymap.of([...yUndoManagerKeymap, ...defaultKeymap]),
  html(),
  markdown(),
  css(),
  javascript(),
];

// Ticket 52 replaces this placeholder. It only proves the bundle builds with each library.
void [EditorView, yCollab, YProvider, Y, extensions];
