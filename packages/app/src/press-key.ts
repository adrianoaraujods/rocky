import { flushSync } from "react-dom"

/**
 * Presses `key`, a `KeyboardEvent.key`, in the field that has the focus, for a
 * key that came before the field did. What a browser does by itself with a
 * trusted key only is done here: typing, deleting and moving the caret. What
 * it changes is on the screen before the next key.
 */
export function pressKey(key: string): void {
  flushSync(() => press(key))
}

function press(key: string): void {
  const field = document.activeElement
  if (!(field instanceof HTMLInputElement)) return
  const isMeant = field.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  )
  if (!isMeant) return
  const from = field.selectionStart ?? field.value.length
  const to = field.selectionEnd ?? from
  const isCaret = from === to
  // A character can take two code units.
  const before = isCaret
    ? (/.$/su.exec(field.value.slice(0, from))?.[0] ?? "")
    : ""
  const after = isCaret ? (/^./su.exec(field.value.slice(to))?.[0] ?? "") : ""
  const replace = (start: number, end: number, text: string) => {
    if (start === end && text === "") return
    field.setRangeText(text, start, end, "end")
    field.dispatchEvent(new InputEvent("input", { bubbles: true }))
  }
  const move = (at: number) => field.setSelectionRange(at, at)
  if (/^.$/su.test(key)) replace(from, to, key)
  else if (key === "Backspace") replace(from - before.length, to, "")
  else if (key === "Delete") replace(from, to + after.length, "")
  else if (key === "ArrowLeft") move(from - before.length)
  else if (key === "ArrowRight") move(to + after.length)
  else if (key === "Home") move(0)
  else if (key === "End") move(field.value.length)
}
