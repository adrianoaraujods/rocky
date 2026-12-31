import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
} from "@excalidraw/excalidraw"
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types"

import { focusDrawing } from "./focus.ts"
import { linkTo, nameOf, typedBrackets } from "./links.ts"

/** Where Ctrl is the system's in a text, and shortcuts are pressed with Cmd. */
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform)

// Links of elements in the drawing that is open: made, changed and removed with
// the app's link picker. Excalidraw keeps them, draws their icon and has the box
// that shows one; it asks the page to follow them (`main.tsx`).

type SceneElement = ReturnType<
  ExcalidrawImperativeAPI["getSceneElements"]
>[number]

export const NO_HASH =
  "A link cannot lead to a file or folder with # in its name."

/** Where Excalidraw writes a text while it is edited. */
const editorIn = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement &&
  target.classList.contains("excalidraw-wysiwyg")
    ? target
    : undefined

const touched = (element: SceneElement, link: string | null) => ({
  ...element,
  link,
  version: element.version + 1,
  versionNonce: Math.floor(Math.random() * 2 ** 31),
  updated: Date.now(),
})

/**
 * Sets the link of the element `id`. That is one step to undo, or part of the
 * edit of a text that is under way.
 */
function setLink(
  api: ExcalidrawImperativeAPI,
  id: string,
  link: string | null,
  { inEdit = false, popup }: { inEdit?: boolean; popup?: false | "info" } = {},
) {
  const elements = api.getSceneElementsIncludingDeleted()
  if (!elements.some((element) => element.id === id && !element.isDeleted))
    throw new Error("it is no longer in the drawing")
  api.updateScene({
    elements: elements.map((element) =>
      element.id === id ? touched(element, link) : element,
    ),
    ...(popup === undefined ? {} : { appState: { showHyperlinkPopup: popup } }),
    captureUpdate: inEdit
      ? CaptureUpdateAction.EVENTUALLY
      : CaptureUpdateAction.IMMEDIATELY,
  })
}

/** The element that is selected, alone. The text in a shape is part of it. */
function selectedElement(
  api: ExcalidrawImperativeAPI,
): SceneElement | undefined {
  const { selectedElementIds: ids } = api.getAppState()
  const [only, ...others] = api
    .getSceneElements()
    .filter(
      (element) =>
        ids[element.id] &&
        !(element.type === "text" && ids[element.containerId ?? ""]),
    )
  return others.length === 0 ? only : undefined
}

/**
 * A text with a link, its top left corner at `x` and `y` in the drawing, for
 * the caller to add: its size is there to place it by.
 */
export function linkedText(
  text: string,
  link: string,
  { x, y }: { x: number; y: number },
): SceneElement {
  const [made] = convertToExcalidrawElements([
    { type: "text", text, link, x, y },
  ])
  if (!made) throw new Error("The text could not be made.")
  return made
}

/**
 * Has Excalidraw's box say the link there is. It says the one from when it was
 * first shown, before an undo too, and sets that again as it closes.
 */
function writeInBox(link: string, stays: boolean) {
  const input = document.querySelector<HTMLInputElement>(
    ".excalidraw-hyperlinkContainer-input",
  )
  if (!input || input.value === link) return
  // Past React, which would not see the change.
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, link)
  // React puts the old one back if it hears of this. A box that stays has to.
  if (!stays) return
  input.dispatchEvent(new Event("input", { bubbles: true }))
  input.select()
}

/** Has the user link elements with the app's link picker. */
export function serveLinks(api: ExcalidrawImperativeAPI): () => void {
  const say = (message: string) => api.setToast({ message, closable: true })
  const complain = (cause: unknown) =>
    say(
      `The link could not be made: ${cause instanceof Error ? cause.message : String(cause)}`,
    )

  /** Set while the picker is open. */
  let isPicking = false
  /** The text that is edited behind the picker. */
  let kept: HTMLTextAreaElement | undefined

  /** Gives `use` the link to what the user picks, and what to call it. */
  async function pick(use: (link: string, name: string) => void) {
    if (isPicking) return
    isPicking = true
    try {
      const picked = await window.rocky.links.pick(undefined, {
        addresses: true,
      })
      if (!picked) return
      const link = linkTo(picked)
      if (link === undefined) say(NO_HASH)
      else use(link, nameOf(picked))
    } catch (cause) {
      complain(cause)
    } finally {
      isPicking = false
    }
  }

  /**
   * Links the text that is edited, or the shape or arrow it is in: that is what
   * Excalidraw selects, and shows the link of. The edit goes on, with the name
   * of what was picked in place of the `[[` at `brackets`.
   */
  function pickInText(editor: HTMLTextAreaElement, brackets?: number) {
    const text = api.getAppState().editingTextElement
    if (!text || isPicking) return
    kept = editor
    // Excalidraw focuses it whenever the drawing changes, which would take the
    // keyboard from the picker.
    editor.focus = () => {}
    const write = (name: string, from: number, to: number) => {
      editor.setRangeText(name, from, to, "preserve")
      editor.dispatchEvent(new Event("input", { bubbles: true }))
    }
    void pick((link, name) => {
      if (!editor.isConnected) throw new Error("the text is no longer edited")
      if (brackets !== undefined) {
        const { value, selectionStart, selectionEnd } = editor
        if (value.slice(brackets, brackets + 2) === "[[") {
          write(name, brackets, brackets + 2)
          // What was typed since is after it.
          const moved = (at: number) =>
            at >= brackets + 2 ? at + name.length - 2 : at
          editor.setSelectionRange(moved(selectionStart), moved(selectionEnd))
        }
      } else if (editor.value.trim() === "") {
        write(name, 0, editor.value.length)
        editor.setSelectionRange(name.length, name.length)
      }
      const shape = text.type === "text" ? text.containerId : null
      setLink(api, shape ?? text.id, link, { inEdit: true })
    }).finally(() => {
      kept = undefined
      // Its own again.
      delete (editor as Partial<HTMLTextAreaElement>).focus
      if (document.hasFocus()) editor.focus()
    })
  }

  // The text goes on being edited behind the picker: Excalidraw would end the
  // edit as the focus leaves it, or the page.
  const onBlur = (event: FocusEvent) => {
    if (kept && (event.target === kept || event.target === window))
      event.stopImmediatePropagation()
  }

  // Typing `[[`.
  let before: string | undefined
  const onBeforeInput = ({ target }: InputEvent) => {
    before = editorIn(target)?.value
  }
  const onInput = ({ target }: Event) => {
    const editor = editorIn(target)
    const was = before
    before = undefined
    if (!editor || was === undefined) return
    const at = typedBrackets(was, editor.value)
    if (at !== undefined) pickInText(editor, at)
  }

  // In a text, Ctrl+K is not Excalidraw's.
  const onKeyDown = (event: KeyboardEvent) => {
    const { key, ctrlKey, metaKey, altKey, shiftKey } = event
    if (!(IS_MAC ? metaKey && !ctrlKey : ctrlKey || metaKey)) return
    if (altKey || shiftKey) return
    if (key.toLowerCase() !== "k") return
    const editor = editorIn(event.target)
    if (!editor) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.repeat) pickInText(editor)
  }

  // Excalidraw opens its box to write a link in for Ctrl+K, its link button, and
  // the entries of its menu and command palette. The picker comes instead, but
  // for the pencil next to a link, which changes the link as it is written, and
  // for a web page put in the drawing, which is nothing but its address.
  let popup = api.getAppState().showHyperlinkPopup
  let isPencil = false
  let written: SceneElement | undefined
  const onChange = (_elements: unknown, state: AppState) => {
    const last = popup
    popup = state.showHyperlinkPopup
    if (popup === last) return
    if (popup !== "editor") {
      if (written) keepWritten(written)
      written = undefined
      // The box goes by itself too, while the user is elsewhere in the app.
      if (document.hasFocus()) focusDrawing()
      return
    }
    const element = selectedElement(api)
    if (
      element &&
      (isPencil || element.type === "embeddable" || element.type === "iframe")
    ) {
      written = { ...element }
      // Not while React is still at the box: it would undo this.
      queueMicrotask(() => writeInBox(written?.link ?? "", true))
      return
    }
    if (element) writeInBox(element.link ?? "", false)
    api.updateScene({ appState: { showHyperlinkPopup: false } })
    if (!element) return
    const { id } = element
    void pick((link) => setLink(api, id, link, { popup: "info" }))
  }

  /**
   * Makes a step to undo of what was written in Excalidraw's box, which leaves
   * it to be undone with whatever comes next. `old` is the element from before.
   */
  function keepWritten(old: SceneElement) {
    const elements = api.getSceneElementsIncludingDeleted()
    const now = elements.find(({ id }) => id === old.id)
    if (!now || now.isDeleted || now.link === old.link) return
    const { link } = now
    // A change is a step only from a state that Excalidraw has kept.
    const { version, versionNonce, updated } = old
    api.updateScene({
      elements: elements.map((element) =>
        element === now
          ? { ...now, link: old.link, version, versionNonce, updated }
          : element,
      ),
      captureUpdate: CaptureUpdateAction.EVENTUALLY,
    })
    setLink(api, old.id, link)
  }

  const onClick = (event: MouseEvent) => {
    const button = (name: string) =>
      event.target instanceof Element &&
      event.target.closest(`.excalidraw-hyperlinkContainer--${name}`) !== null
    if (button("edit")) {
      isPencil = true
      // The box opens as the click is handled.
      setTimeout(() => (isPencil = false))
      return
    }
    const element = button("remove") ? selectedElement(api) : undefined
    if (!element) return
    // Excalidraw's own removal is no step to undo either.
    event.preventDefault()
    event.stopImmediatePropagation()
    setLink(api, element.id, null, { popup: false })
    setTimeout(focusDrawing)
  }

  const stopHearing = api.onChange(onChange)
  // Ahead of Excalidraw.
  window.addEventListener("blur", onBlur, true)
  window.addEventListener("beforeinput", onBeforeInput, true)
  window.addEventListener("input", onInput, true)
  window.addEventListener("keydown", onKeyDown, true)
  window.addEventListener("click", onClick, true)
  return () => {
    stopHearing()
    window.removeEventListener("blur", onBlur, true)
    window.removeEventListener("beforeinput", onBeforeInput, true)
    window.removeEventListener("input", onInput, true)
    window.removeEventListener("keydown", onKeyDown, true)
    window.removeEventListener("click", onClick, true)
  }
}
