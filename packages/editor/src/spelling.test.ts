import { EditorSelection } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { type SpellChecker, spelling } from "./spelling.ts"

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

/** A dictionary with the words of `right`, which are looked up as asked. */
function dictionary(right: string) {
  let words: Set<string> | null = new Set(right.split(" "))
  const known = new Set<string>()
  const listeners = new Set<() => void>()
  const asked: string[][] = []
  return {
    asked,
    /** Other languages from now on, or none. */
    become(next: string | null) {
      words = next === null ? null : new Set(next.split(" "))
      for (const listener of listeners) listener()
    },
    isReady: () => words !== null,
    isWrong: (word) => (known.has(word) ? !words?.has(word) : undefined),
    check: async (looked) => {
      asked.push([...looked])
      for (const word of looked) known.add(word)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } satisfies SpellChecker & Record<string, unknown>
}

/** An editor whose prose is all that is not between backticks. */
function open(doc: string, checker: SpellChecker) {
  const view = new EditorView({
    parent: document.body,
    doc,
    extensions: spelling(checker, {
      source: (state) => state.doc,
      read: async (state) =>
        [...state.doc.toString().matchAll(/`[^`]*`|[^`]+/g)]
          .filter(([text]) => !text.startsWith("`"))
          .map(({ 0: text, index }) => ({
            from: index,
            to: index + text.length,
          })),
    }),
  })
  const underlined = () =>
    [...view.dom.querySelectorAll(".cm-misspelled")].map(
      (mark) => mark.textContent,
    )
  const type = (text: string, at = view.state.doc.length) =>
    view.dispatch({
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
      userEvent: "input.type",
    })
  return { view, underlined, type }
}

const pause = () => vi.advanceTimersByTimeAsync(1000)

it("underlines the wrong words of the prose only", async () => {
  const { view, underlined } = open(
    "the noet `cdoe` and teh",
    dictionary("the and"),
  )
  await pause()
  expect(underlined()).toEqual(["noet", "teh"])
  expect(view.contentDOM.getAttribute("spellcheck")).toBe("false")
})

it("takes words whole, with accents, apostrophes and hyphens", async () => {
  const checker = dictionary("")
  open("Não, copo-d'água (don’t) cafe\u0301. «Fim»", checker)
  await pause()
  expect(checker.asked.flat()).toEqual([
    "Não",
    "copo-d'água",
    "don’t",
    "café",
    "Fim",
  ])
})

it("leaves out addresses, paths, names in code and halves of words", async () => {
  const checker = dictionary("")
  open(
    "see https://a.example/b src/main.ts index.html me@example.com #tag snake_case JavaScript 3rd x2 **un**done",
    checker,
  )
  await pause()
  expect(checker.asked.flat()).toEqual(["see"])
})

it("waits for a word to be finished", async () => {
  const { view, underlined, type } = open("the ", dictionary("the"))
  type("noet")
  await pause()
  expect(underlined()).toEqual([])

  type(" ")
  await pause()
  expect(underlined()).toEqual(["noet"])

  // Going back to it does not hide the mark, and correcting it does.
  view.dispatch({ selection: EditorSelection.cursor(6) })
  await pause()
  expect(underlined()).toEqual(["noet"])
  type("x", 6)
  expect(underlined()).toEqual([])
  await pause()
  expect(underlined()).toEqual([])
  view.dispatch({ selection: EditorSelection.cursor(0) })
  await pause()
  expect(underlined()).toEqual(["noxet"])
})

it("asks only about words it does not know yet", async () => {
  const checker = dictionary("the")
  const { type } = open("the noet the", checker)
  await pause()
  type(" the noet new ")
  await pause()
  expect(checker.asked).toEqual([["the", "noet"], ["new"]])
})

it("follows the languages at once", async () => {
  const checker = dictionary("the")
  const { underlined } = open("the nota", checker)
  await pause()
  expect(underlined()).toEqual(["nota"])
  checker.become("nota")
  expect(underlined()).toEqual(["the"])
  checker.become("the nota")
  expect(underlined()).toEqual([])
  checker.become("nota")
  expect(underlined()).toEqual(["the"])
  checker.become(null)
  expect(underlined()).toEqual([])
})

it("adds marks between those there are", async () => {
  const checker = dictionary("b c d e")
  const { underlined } = open("a b c d e f", checker)
  await pause()
  expect(underlined()).toEqual(["a", "f"])
  checker.become("x")
  expect(underlined()).toEqual(["a", "b", "c", "d", "e", "f"])
})
