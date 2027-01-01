import { history, undo } from "@codemirror/commands"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSections,
} from "@rocky/ui/components/context-menu"
import type { Spelling } from "@rocky/spelling"
import { act, cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"

import { type OwnWords, OwnWordsContext } from "../own-words.tsx"
import { SpellingContext } from "../spelling.tsx"
import type { Word } from "./run.ts"
import { useSpellingItems } from "./spelling-items.tsx"

// Jsdom has no layout: CodeMirror's measuring only needs the call.
Range.prototype.getClientRects = () => document.body.getClientRects()

const views: EditorView[] = []
afterEach(() => {
  cleanup()
  for (const view of views.splice(0)) view.destroy()
})

/** The menu of the note “A **wrod** here”, open on its wrong word. */
function openMenu({ readOnly = false } = {}) {
  const editor = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: "A **wrod** here",
      selection: { anchor: 5 },
      extensions: [history(), EditorState.readOnly.of(readOnly)],
    }),
  })
  views.push(editor)
  const word: Word = { editor, from: 4, to: 8, text: "wrod" }
  const answering = new EventTarget()
  const answer = new Promise<string[]>((resolve, reject) => {
    answering.addEventListener("answer", (event) =>
      resolve((event as CustomEvent<string[]>).detail),
    )
    answering.addEventListener("fail", () => reject(new Error("no worker")))
  })
  const spelling = { suggest: () => answer } as unknown as Spelling
  const own = { words: [], add: vi.fn<OwnWords["add"]>(async () => {}) }
  const tell = vi.fn<(message: string | undefined) => void>()
  function Items() {
    return (
      <ContextMenuSections
        sections={[
          useSpellingItems(word, tell),
          [<ContextMenuItem key="usual">Usual</ContextMenuItem>],
        ]}
      />
    )
  }
  render(
    <SpellingContext value={spelling}>
      <OwnWordsContext value={own as unknown as OwnWords}>
        <ContextMenu
          open
          onOpenChange={() => {}}
          label="Writing"
          anchor={{ x: 0, y: 0 }}
        >
          <Items />
        </ContextMenu>
      </OwnWordsContext>
    </SpellingContext>,
  )
  return {
    editor,
    own,
    tell,
    answer: (words: string[]) =>
      act(async () => {
        answering.dispatchEvent(new CustomEvent("answer", { detail: words }))
      }),
    fail: () =>
      act(async () => {
        answering.dispatchEvent(new Event("fail"))
      }),
    items: () =>
      screen.getAllByRole("menuitem").map(({ textContent }) => textContent),
  }
}

it("replaces the word alone, as one step to undo", async () => {
  const { editor, answer, items, tell } = openMenu()
  expect(items()).toEqual([
    "Finding suggestions…",
    "Add to dictionary",
    "Usual",
  ])
  await answer(["word", "rod"])
  expect(items()).toEqual(["word", "rod", "Add to dictionary", "Usual"])

  await userEvent.click(screen.getByRole("menuitem", { name: "word" }))
  expect(editor.state.doc.toString()).toBe("A **word** here")
  expect(editor.state.selection.main.head).toBe(8)
  expect(tell).toHaveBeenLastCalledWith(undefined)
  undo(editor)
  expect(editor.state.doc.toString()).toBe("A **wrod** here")
})

it("leaves a note alone that changed while the menu was open", async () => {
  const { editor, answer, tell } = openMenu()
  await answer(["word"])
  editor.dispatch({ changes: { from: 0, insert: "New. " } })
  await userEvent.click(screen.getByRole("menuitem", { name: "word" }))
  expect(editor.state.doc.toString()).toBe("New. A **wrod** here")
  expect(tell).toHaveBeenLastCalledWith(
    "“wrod” was not replaced, as the note changed meanwhile.",
  )
})

it("keeps the item the keyboard is on as the suggestions come", async () => {
  const { answer, own, items } = openMenu()
  const add = screen.getByRole("menuitem", { name: "Add to dictionary" })
  const user = userEvent.setup()
  await user.hover(add)
  await vi.waitFor(() => expect(document.activeElement).toBe(add))
  await answer(["one", "two", "three", "four", "five"])
  expect(items()).toHaveLength(7)
  expect(document.activeElement).toBe(add)
  expect(add.hasAttribute("data-highlighted")).toBe(true)
  await user.keyboard("{ArrowUp}{ArrowDown}{Enter}")
  expect(own.add).toHaveBeenCalledExactlyOnceWith("wrod")
})

it("says that there are none, or why, and why a word was not added", async () => {
  const { answer, own, items, tell } = openMenu()
  await answer([])
  expect(items()[0]).toBe("No suggestions")
  own.add.mockRejectedValueOnce(new Error("the disk is full"))
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Add to dictionary" }),
  )
  await vi.waitFor(() =>
    expect(tell).toHaveBeenLastCalledWith(
      "“wrod” was not added to the dictionary: the disk is full",
    ),
  )
  cleanup()

  const failing = openMenu()
  await failing.fail()
  expect(failing.items()[0]).toBe("No suggestions: no worker")
})

it("only adds the word of a note that is only read", () => {
  const { items } = openMenu({ readOnly: true })
  expect(items()).toEqual(["Add to dictionary", "Usual"])
})
