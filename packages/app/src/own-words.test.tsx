import type { Client, VaultDelta, VaultRef } from "@rocky/client"
import type { Spelling } from "@rocky/spelling"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"

import { OwnWordsProvider, OwnWordsSetting } from "./own-words.tsx"
import { SpellingContext } from "./spelling.tsx"

afterEach(cleanup)

const vaultNamed = (name: string) => ({ kind: "server", name }) as VaultRef

function setUp(before: string[] = []) {
  const file = { words: before, error: undefined as Error | undefined }
  const listeners: ((delta: VaultDelta) => void)[] = []
  const client = {
    readDictionary: async () => {
      if (file.error) throw file.error
      return file.words
    },
    addWord: async (word: string) => {
      if (file.error) throw file.error
      file.words = [...file.words, word]
    },
    removeWord: async (word: string) => {
      file.words = file.words.filter((one) => one !== word)
    },
    watchVault: (listener: (delta: VaultDelta) => void) => {
      listeners.push(listener)
      return () => {}
    },
  } as unknown as Client
  const setWords = vi.fn<Spelling["setWords"]>()
  const spelling = { setWords } as unknown as Spelling
  const page = (vault: VaultRef | undefined) => (
    <SpellingContext value={spelling}>
      <OwnWordsProvider client={client} vault={vault}>
        <OwnWordsSetting />
      </OwnWordsProvider>
    </SpellingContext>
  )
  const { rerender } = render(page(vaultNamed("One")))
  return {
    file,
    known: () => setWords.mock.lastCall?.[0],
    changed: (path: string) =>
      act(async () =>
        listeners.at(-1)?.({ added: [], removed: [], changed: [path] }),
      ),
    openVault: (vault: VaultRef | undefined) => rerender(page(vault)),
  }
}

it("lists the words, and adds and removes them", async () => {
  const user = userEvent.setup()
  const { file, known } = setUp(["Rocky", "ação"])
  await screen.findByText("ação")
  expect(known()).toEqual(["Rocky", "ação"])

  const field = screen.getByRole("textbox", { name: "Word to add" })
  await user.type(field, " d’água {Enter}")
  await screen.findByText("d'água")
  expect(field).toHaveProperty("value", "")
  expect(known()).toEqual(["Rocky", "ação", "d'água"])

  await user.click(screen.getByRole("button", { name: "Remove Rocky" }))
  await waitFor(() => expect(screen.queryByText("Rocky")).toBeNull())
  expect(file.words).toEqual(["ação", "d'água"])
  expect(document.activeElement).toBe(field)
})

it("says why a word was not added, and keeps it in the field", async () => {
  const user = userEvent.setup()
  const { file } = setUp()
  const field = await screen.findByRole("textbox", { name: "Word to add" })
  await user.type(field, "two words{Enter}")
  expect(screen.getByRole("alert").textContent).toBe("Add one word at a time.")

  file.error = new Error("the disk is full")
  await user.clear(field)
  await user.type(field, "typst{Enter}")
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "“typst” could not be added: the disk is full",
    ),
  )
  expect(field).toHaveProperty("value", "typst")

  file.error = undefined
  await user.click(screen.getByRole("button", { name: "Add" }))
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
})

it("takes in what another program changed, and keeps the words it can't read", async () => {
  const { file, known, changed } = setUp(["one"])
  await screen.findByText("one")
  file.words = ["one", "two"]
  await changed("Note.md")
  expect(known()).toEqual(["one"])
  await changed(".rocky/dictionary.txt")
  expect(known()).toEqual(["one", "two"])

  file.error = new Error("not UTF-8 text")
  await changed(".rocky/dictionary.txt")
  expect(known()).toEqual(["one", "two"])
  expect(screen.getByRole("alert").textContent).toContain("not UTF-8 text")
})

it("leaves one vault's words behind when another opens", async () => {
  const { file, known, openVault } = setUp(["one"])
  await screen.findByText("one")
  file.words = ["other"]
  openVault(undefined)
  expect(known()).toEqual([])
  openVault(vaultNamed("Two"))
  await screen.findByText("other")
  expect(known()).toEqual(["other"])
})
