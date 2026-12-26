import { afterEach, expect, it, vi } from "vitest"

import { pressKey } from "./press-key.ts"

afterEach(() => document.body.replaceChildren())

function field() {
  const input = document.body.appendChild(document.createElement("input"))
  input.focus()
  return input
}

it("types, deletes and moves the caret as the keyboard does", () => {
  const input = field()
  const heard = vi.fn<() => void>()
  input.addEventListener("input", heard)
  for (const key of ["b", "😀", "Backspace", "ArrowLeft", "a", "End", " "])
    pressKey(key)
  expect(input.value).toBe("ab ")
  for (const key of ["Home", "Delete", "ArrowRight", "c", "Shift"])
    pressKey(key)
  expect(input.value).toBe("bc ")
  expect(heard).toHaveBeenCalledTimes(7)
})

it("leaves a key alone that the field has a use for", () => {
  const input = field()
  input.addEventListener("keydown", (event) => event.preventDefault())
  pressKey("a")
  expect(input.value).toBe("")
})

it("types nowhere but in a field", () => {
  const input = field()
  input.blur()
  pressKey("a")
  expect(input.value).toBe("")
})
