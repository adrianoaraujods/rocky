import { Facet, Prec, type Extension } from "@codemirror/state"
import { EditorView, ViewPlugin } from "@codemirror/view"

import { isMac } from "../shortcut-keys.ts"
import type { Language } from "./paragraphs.ts"
import type { WritingCommand } from "./items.ts"

// What a note's editor hears for the writing menu: the presses that open it,
// and the keys of its items.

/** The note an editor shows. */
export type WrittenNote = {
  language: Language
  path: string
  /** One of the open vault; else it links to nothing and embeds nothing. */
  inVault: boolean
}

export type MenuAnchor = { x: number; y: number } | Element

/** What the app does for the editors of notes. */
export type WritingHost = {
  /** The item whose shortcut `event` is. */
  commandOf(event: KeyboardEvent): WritingCommand | undefined
  run(command: WritingCommand, view: EditorView): void
  /** Opens the menu for the note in `view`. */
  openMenu(view: EditorView, anchor: MenuAnchor): void
}

const writtenNote = Facet.define<WrittenNote, WrittenNote | undefined>({
  combine: (notes) => notes[0],
})

/** The note in `view`; undefined for an editor that the menu is not for. */
export const noteIn = (view: EditorView): WrittenNote | undefined =>
  view.state.facet(writtenNote)

/** Whether the keyboard asked for the menu that opens next. */
let askedByKey = false

/** Fields inside the editor, as those of a search, keep the browser's menu. */
const isField = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input:not([type=checkbox]), textarea, select") !== null

/** A press that opens a menu must not move the cursor out of the selection. */
const pressForMenu = Prec.highest(
  EditorView.domEventHandlers({
    mousedown: (event, view) => {
      const opens =
        event.button === 2 || (isMac() && event.ctrlKey && event.button === 0)
      if (!opens || isField(event.target)) return false
      view.focus()
      return true
    },
  }),
)

/**
 * Gets the text in `editor` ready for the menu that `event` asks for, and says
 * where to open it. A press in the selection keeps it; one outside puts the
 * cursor there, and a finger selects the word under it.
 */
export function menuPlace(editor: EditorView, event: MouseEvent): MenuAnchor {
  const { clientX: x, clientY: y } = event
  const { main } = editor.state.selection
  if (askedByKey) {
    const caret = editor.coordsAtPos(main.head)
    return caret ? { x: caret.left, y: caret.bottom } : editor.dom
  }
  const isTouch = "pointerType" in event && event.pointerType === "touch"
  // A frame selects the word itself: only it knows where its source is.
  const isFrame =
    event.target instanceof Element &&
    event.target.closest("[data-typst-frame]") !== null
  const at = isTouch && isFrame ? null : editor.posAtCoords({ x, y })
  const isInSelection =
    at !== null && !main.empty && main.from <= at && main.to >= at
  if (at !== null && !isInSelection) {
    const word = isTouch ? editor.state.wordAt(at) : null
    editor.dispatch({
      selection: word
        ? { anchor: word.from, head: word.to }
        : { anchor: at, head: at },
      userEvent: "select.pointer",
    })
  }
  return { x, y }
}

function onPress() {
  askedByKey = false
}

/** Has the editor of `note` open the menu, and hear the keys of its items. */
export function noteInput(note: WrittenNote, host: WritingHost): Extension {
  const hears = ViewPlugin.define((view) => {
    // On the element around the text: the frames and widgets in it keep their
    // events from the editor.
    const { dom } = view
    const onKey = (event: KeyboardEvent) => {
      askedByKey =
        event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)
      if (event.isComposing || isField(event.target)) return
      const command = host.commandOf(event)
      if (!command) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) host.run(command, view)
    }
    const onMenu = (event: MouseEvent) => {
      if (isField(event.target)) return
      event.preventDefault()
      host.openMenu(view, menuPlace(view, event))
    }
    dom.addEventListener("keydown", onKey, true)
    dom.addEventListener("pointerdown", onPress, true)
    dom.addEventListener("contextmenu", onMenu)
    return {
      destroy() {
        dom.removeEventListener("keydown", onKey, true)
        dom.removeEventListener("pointerdown", onPress, true)
        dom.removeEventListener("contextmenu", onMenu)
      },
    }
  })
  return [writtenNote.of(note), pressForMenu, hears]
}
