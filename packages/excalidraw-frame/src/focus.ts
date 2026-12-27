/**
 * Gives Excalidraw the keyboard when nothing in the page has it, as after a
 * dialog of the app, a closed menu or a button that is gone. Excalidraw takes
 * keys only while something in it has the focus.
 */
export function focusDrawing() {
  if (document.activeElement === document.body)
    document
      .querySelector<HTMLElement>(".excalidraw-container")
      ?.focus({ preventScroll: true })
}
