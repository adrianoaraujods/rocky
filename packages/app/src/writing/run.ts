import { startCompletion } from "@codemirror/autocomplete"
import { isolateHistory, selectAll } from "@codemirror/commands"
import {
  type ChangeSet,
  EditorSelection,
  type EditorState,
  type Text,
} from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { MarkdownLinks } from "@rocky/client"
import { pasteUrl, propertiesHeaderEnd, withTypstTokens } from "@rocky/editor"

import { insertTable, leaveCell, writingEditor } from "../markdown-table.ts"
import { isMac } from "../shortcut-keys.ts"
import { messageOf } from "../tab-state.tsx"
import {
  blockEdit,
  embedEdit,
  externalLinkEdit,
  footnoteEdit,
  linkEdit,
} from "./inserts.ts"
import { itemOf, type WritingCommand } from "./items.ts"
import { readMarkdown } from "./markdown.ts"
import { clearEdit, type Edit, formatEdit, type Reading } from "./marks.ts"
import { noteIn } from "./note-input.ts"
import { paragraphEdit } from "./paragraphs.ts"
import { readTypst } from "./typst.ts"

// Runs the items of the writing menu on the editor of a note.

export type RunHost = {
  /** How links in Markdown notes are written (the workspace setting). */
  links(): MarkdownLinks | undefined
  /** Says why nothing was done; undefined once something was. */
  tell(message: string | undefined): void
  /** Has the user choose a file to embed. */
  chooseEmbed(view: EditorView): void
}

/** The last format given in an editor, to give the text back as it was. */
type LastFormat = {
  command: WritingCommand
  doc: Text
  selection: EditorSelection
  undo: ChangeSet
  before: EditorSelection
}
const lastFormats = new WeakMap<EditorView, LastFormat>()

/**
 * Reads the text in `editor` and has `act` use it. A Typst note is read once
 * the engine has answered for the text as it is; `act` gets nothing when it
 * cannot.
 */
export function withReading(
  editor: EditorView,
  act: (reading: Reading | undefined) => void,
): void {
  const language = noteIn(editor)?.language ?? "markdown"
  if (language === "markdown")
    return act(readMarkdown(editor.state.doc.toString()))
  withTypstTokens(editor, (tokens) => {
    const { state } = editor
    act(
      tokens && readTypst(state.doc.toString(), tokens, typstTextStart(state)),
    )
  })
}

/** Where the text of a Typst note starts, after its properties. */
export function typstTextStart(state: EditorState): number {
  const end = propertiesHeaderEnd(state)
  return end === null ? 0 : Math.min(end + 1, state.doc.length)
}

/** Makes an edit as one step to undo, with the selection kept. */
function make(editor: EditorView, { changes, cursor }: Edit) {
  const { state } = editor
  const set = state.changes(changes)
  const { anchor, head, empty } = state.selection.main
  const map = (at: number, other: number) =>
    set.mapPos(at, empty || at < other ? 1 : -1)
  editor.dispatch({
    changes: set,
    selection:
      cursor === undefined
        ? { anchor: map(anchor, head), head: map(head, anchor) }
        : { anchor: cursor },
    annotations: isolateHistory.of("full"),
    userEvent: "input.writing",
    scrollIntoView: true,
  })
  return set
}

function format(
  editor: EditorView,
  command: WritingCommand,
  edit: Edit | undefined,
): boolean {
  const { doc, selection } = editor.state
  const last = lastFormats.get(editor)
  lastFormats.delete(editor)
  if (
    last?.command === command &&
    last.doc.eq(doc) &&
    last.selection.eq(selection)
  ) {
    editor.dispatch({
      changes: last.undo,
      selection: last.before,
      annotations: isolateHistory.of("full"),
      userEvent: "input.writing",
      scrollIntoView: true,
    })
    return true
  }
  if (!edit) return false
  const undo = make(editor, edit).invert(doc)
  lastFormats.set(editor, {
    command,
    doc: editor.state.doc,
    selection: editor.state.selection,
    undo,
    before: selection,
  })
  return true
}

/** The edit that `command` makes to the text of `editor`. */
function editOf(
  command: WritingCommand,
  editor: EditorView,
  reading: Reading,
  links: MarkdownLinks | undefined,
): Edit | undefined {
  const { main } = editor.state.selection
  const item = itemOf(command)
  switch (item.kind) {
    case "format":
      return formatEdit(reading, main, item.format, item.color)
    case "paragraph":
      return paragraphEdit(reading, main, item.paragraph)
    case "block":
      return blockEdit(reading, main, item.block)
  }
  switch (command) {
    case "add-link":
      return linkEdit(reading, main, links)
    case "add-external-link":
      return externalLinkEdit(reading, main)
    case "insert-footnote":
      return footnoteEdit(reading, main)
    case "clear-formatting":
      return clearEdit(reading, main)
    default:
      return undefined
  }
}

/** Does what the menu's item `command` does to the note in `view`. */
export function runWriting(
  command: WritingCommand,
  view: EditorView,
  host: RunHost,
): void {
  const editor = writingEditor(view)
  const item = itemOf(command)
  editor.focus()
  if (item.kind === "text" && item.reads) {
    if (command === "select-all") selectAll(editor)
    else void copy(editor, host)
    return
  }
  if (editor.state.readOnly) {
    host.tell("The note can't be changed while it is only read.")
    return
  }
  switch (command) {
    case "cut":
      void cut(editor, host)
      return
    case "paste":
    case "paste-plain-text":
      void paste(editor, host, command === "paste-plain-text")
      return
    case "embed-file":
      host.chooseEmbed(view)
      return
  }
  const isBlock = item.kind === "block"
  if (isBlock) {
    // It goes below a table, not in the cell that is written.
    leaveCell(view)
    if (item.block === "table" && noteIn(view)?.language === "markdown") {
      insertTable(view)
      host.tell(undefined)
      return
    }
  }
  const target = isBlock ? view : editor
  withReading(target, (reading) => {
    if (!target.dom.isConnected) return
    if (!reading) {
      host.tell(`${nameOf(command)} was not done: the note could not be read.`)
      return
    }
    const edit = editOf(command, target, reading, host.links())
    if (item.kind === "format") {
      if (format(target, command, edit)) return host.tell(undefined)
    } else if (edit) {
      make(target, edit)
      if (isBlock) view.focus()
      // Offers the notes, where a link's target has none yet.
      if (command === "add-link") startCompletion(target)
      return host.tell(undefined)
    }
    host.tell(`${nameOf(command)} can't be used on the text selected.`)
  })
}

/** A word in an editor, as it was when the menu opened. */
export type Word = {
  editor: EditorView
  from: number
  to: number
  text: string
}

/** Puts `by` in place of `word`, as one step to undo. */
export function replaceWord(
  { editor, from, to, text }: Word,
  by: string,
  tell: RunHost["tell"],
): void {
  const { state } = editor
  if (
    !editor.dom.isConnected ||
    state.readOnly ||
    state.sliceDoc(from, to) !== text
  ) {
    tell(`“${text}” was not replaced, as the note changed meanwhile.`)
    return
  }
  make(editor, {
    changes: [{ from, to, insert: by }],
    cursor: from + by.length,
  })
  editor.focus()
  tell(undefined)
}

const nameOf = (command: WritingCommand) =>
  `“${itemOf(command).label.replace("…", "")}”`

/** Puts what `write` gives at the cursor; throws when it can't be there. */
export function embedIn(view: EditorView, write: (after: string) => string) {
  if (!view.dom.isConnected) throw new Error("the note was closed")
  const editor = writingEditor(view)
  if (editor.state.readOnly) throw new Error("the note is only read now")
  const reading = readNow(editor)
  if (!reading) throw new Error("the note could not be read")
  const edit = embedEdit(reading, editor.state.selection.main, write)
  if (!edit) throw new Error("it can't be where the cursor is")
  make(editor, edit)
  editor.focus()
}

/** What is known of the text now, if the engine has answered for it. */
export function readNow(editor: EditorView): Reading | undefined {
  let now: Reading | undefined
  withReading(editor, (reading) => {
    now = reading
  })
  return now
}

const keys = (letter: string) => (isMac() ? `⌘${letter}` : `Ctrl+${letter}`)

function clipboard(): Clipboard {
  if (!navigator.clipboard)
    throw new Error("the clipboard needs a page served over HTTPS")
  return navigator.clipboard
}

/** Copies the selection; false when it could not. */
async function copy(editor: EditorView, host: RunHost): Promise<boolean> {
  const { state } = editor
  const { from, to } = state.selection.main
  if (from === to) return false
  const text = state
    .facet(EditorView.clipboardOutputFilter)
    .reduce((out, filter) => filter(out, state), state.sliceDoc(from, to))
  try {
    await clipboard().writeText(text)
    host.tell(undefined)
    return true
  } catch (cause) {
    host.tell(
      `The text could not be copied: ${messageOf(cause)}. Use ${keys("C")}.`,
    )
    return false
  }
}

async function cut(editor: EditorView, host: RunHost) {
  const { doc, selection } = editor.state
  if (!(await copy(editor, host))) return
  const { state } = editor
  if (!state.doc.eq(doc) || !state.selection.eq(selection) || state.readOnly) {
    host.tell("The text was copied but not cut, as the note changed meanwhile.")
    return
  }
  editor.dispatch({
    ...state.replaceSelection(""),
    annotations: isolateHistory.of("full"),
    userEvent: "delete.cut",
    scrollIntoView: true,
  })
}

async function paste(editor: EditorView, host: RunHost, isPlain: boolean) {
  let text: string
  try {
    text = await clipboard().readText()
  } catch {
    host.tell(
      `Rocky may not read the clipboard here. Use ${keys("V")} to paste.`,
    )
    return
  }
  const { state } = editor
  if (state.readOnly || !editor.dom.isConnected) {
    host.tell("Nothing was pasted: the note can't be changed now.")
    return
  }
  host.tell(undefined)
  if (!text) return
  if (!isPlain) {
    if (noteIn(editor)?.language === "typst" && pasteUrl(editor, text)) return
    text = state
      .facet(EditorView.clipboardInputFilter)
      .reduce((given, filter) => filter(given, state), text)
  }
  editor.dispatch({
    ...state.replaceSelection(state.toText(text)),
    annotations: isolateHistory.of("full"),
    userEvent: "input.paste",
    scrollIntoView: true,
  })
}
