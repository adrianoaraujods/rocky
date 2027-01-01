import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { FileChangedError } from "@rocky/client"
import { documentText, external, fileText, lineEndings } from "@rocky/editor"
import { act, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { OpenTexts, OpenTextsContext } from "./open-texts.ts"
import { useAutosave, useOpenEditor } from "./use-autosave.ts"
import { useTaking } from "./use-taking.ts"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** Numbers from 0 to 1, the same for one `seed`. */
function numbers(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

const START = "alpha beta\n\nmiddle\n\ngamma delta\n"

/** A file that takes a while to write, which other programs write too. */
function slowFile(random: () => number) {
  const file = { text: START, failing: false }
  let queue: Promise<unknown> = Promise.resolve()
  const write = (_path: string, text: string, base?: string) => {
    const done = queue.then(async () => {
      await new Promise((wait) => setTimeout(wait, random() * 900))
      if (file.failing) throw new Error("disk full")
      if (base !== undefined && file.text !== base && file.text !== text)
        throw new FileChangedError(file.text)
      file.text = text
    })
    queue = done.catch(() => {})
    return done
  }
  // Calls run in the order they are made, as in every transport.
  const read = () => queue.then(() => file.text)
  return { file, read, write }
}

function openEditor(
  texts: OpenTexts,
  write: ReturnType<typeof slowFile>["write"],
  text: string,
) {
  const view: { current: EditorView | null } = { current: null }
  const { result, unmount } = renderHook(
    () => {
      const save = useAutosave({ path: "a.md", write })
      const taking = useTaking(view, save)
      useOpenEditor(undefined, "a.md", save, taking)
      return save
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <OpenTextsContext value={texts}>{children}</OpenTextsContext>
      ),
    },
  )
  act(() => result.current.opened(text))
  const editor = new EditorView({
    state: EditorState.create({
      doc: documentText(text),
      extensions: [
        lineEndings(text),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return
          if (update.transactions.some((tr) => tr.annotation(external))) return
          result.current.edit(fileText(update.state))
        }),
      ],
    }),
  })
  view.current = editor
  act(() => result.current.joined())
  return {
    save: () => result.current,
    text: () => fileText(editor.state),
    type(part: number, word: string) {
      const { doc } = editor.state
      // Far from what other programs write: in one word only one side is kept.
      const from =
        part < 0.5
          ? Math.round(part * 8)
          : doc.length - Math.round((1 - part) * 8)
      act(() => editor.dispatch({ changes: { from, insert: word } }))
    },
    close() {
      unmount()
      editor.destroy()
    },
  }
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

/** Types at random in `editors`, while the file changes in other ways too. */
async function typeAtRandom(seed: number, other: "fails" | "reopens") {
  const random = numbers(seed)
  const { file, read, write } = slowFile(random)
  const texts = new OpenTexts()
  const editors = [1, 2, 3].map(() => openEditor(texts, write, START))
  let typed = ""
  let outside = 0
  const letter = (step: number) => {
    const next = String.fromCharCode(0x4e00 + step)
    typed += next
    return next
  }
  for (let step = 0; step < 40; step++) {
    const kind = random()
    if (kind < 0.75)
      editors[Math.floor(random() * 3)].type(random(), letter(step))
    else if (kind < 0.85) {
      if (other === "fails") file.failing = !file.failing
      else {
        const at = Math.floor(random() * 3)
        // As a tab does: it goes once its edits are saved.
        while (editors[at].save().unsaved()) {
          void editors[at].save().flush()
          await wait(100)
        }
        editors[at].close()
        editors[at] = openEditor(texts, write, file.text)
      }
    } else if (kind < 0.92) {
      // Another program writes, and the watcher tells every editor.
      file.text = file.text.replace("\n\n", `\n\n${letter(step)}\n\n`)
      outside += 1
      for (const editor of editors) void editor.save().reread(read)
    }
    await wait(random() * (random() < 0.3 ? 900 : 60))
  }
  file.failing = false
  await wait(5000)
  // What failed waits for its next save.
  for (const editor of editors) void editor.save().flush()
  await wait(5000)

  const shown = editors.map((editor) => editor.text())
  for (const editor of editors) editor.close()
  return {
    lost: [...typed].filter((one) => !file.text.includes(one)),
    // Only what was typed, and the breaks around what another program wrote.
    added: file.text.length - START.length - typed.length - 2 * outside,
    shown: shown.filter((text) => text !== file.text),
  }
}

const KEPT = { lost: [], added: 0, shown: [] }
const SEEDS = Array.from({ length: 40 }, (_, seed) => seed + 1)

describe("three editors of a file lose nothing typed, and double nothing", () => {
  it.each(SEEDS)("while saves fail (%i)", async (seed) => {
    expect(await typeAtRandom(seed, "fails")).toEqual(KEPT)
  })
  it.each(SEEDS)("while they close and open (%i)", async (seed) => {
    expect(await typeAtRandom(seed, "reopens")).toEqual(KEPT)
  })
})
