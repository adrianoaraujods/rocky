import type { Client, WorkspaceSettings } from "@rocky/client"
import type { LanguageState, Spelling } from "@rocky/spelling"
import { act, cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"

import { SpellingContext, SpellingNotice } from "./spelling.tsx"
import { WorkspaceSettingsPanel } from "./workspace-settings.tsx"

afterEach(cleanup)

const box = (name: string) => screen.getByRole("checkbox", { name })

function fakeSpelling() {
  let chosen: readonly LanguageState[] = []
  const listeners = new Set<() => void>()
  const about = {
    licence: "MPL 2.0",
    source: "https://a.example",
    megabytes: 1,
  }
  const spelling: Spelling = {
    languages: [
      { id: "en-US", name: "English", ...about },
      { id: "pt-BR", name: "Portuguese", ...about },
    ],
    choose: () => {},
    chosen: () => chosen,
    retry: vi.fn<() => void>(),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    isReady: () => false,
    isWrong: () => undefined,
    check: async () => {},
    setWords: () => {},
    suggest: async () => [],
  }
  return {
    spelling,
    become: (next: readonly LanguageState[]) =>
      act(() => {
        chosen = next
        for (const listener of listeners) listener()
      }),
  }
}

it("keeps the languages chosen in the vault, none at first", async () => {
  const user = userEvent.setup()
  let saved = { ignore: [], snippets: [] } as unknown as WorkspaceSettings
  const client = {
    readSettings: async () => saved,
    listSnippets: async () => [],
    writeSettings: async (next: WorkspaceSettings) => {
      saved = next
    },
  } as unknown as Client
  const { spelling, become } = fakeSpelling()
  render(
    <SpellingContext value={spelling}>
      <WorkspaceSettingsPanel client={client} />
    </SpellingContext>,
  )
  await screen.findByRole("group", { name: "Spelling" })
  expect(box("English")).toHaveProperty("checked", false)

  await user.click(box("English"))
  await user.click(box("Portuguese"))
  expect(saved["spelling.languages"]).toEqual(["en-US", "pt-BR"])

  // Without a network the language stays on, and says so.
  become([{ id: "pt-BR", state: "failed", problem: "there is no connection" }])
  expect(screen.getByText(/No dictionary: there is no connection/)).toBeTruthy()
  expect(box("Portuguese")).toHaveProperty("checked", true)

  await user.click(box("English"))
  expect(saved["spelling.languages"]).toEqual(["pt-BR"])
})

it("says why nothing is checked until the dictionary is there", async () => {
  const { spelling, become } = fakeSpelling()
  render(
    <SpellingContext value={spelling}>
      <SpellingNotice />
    </SpellingContext>,
  )
  expect(screen.queryByRole("alert")).toBeNull()

  become([
    { id: "en-US", state: "ready" },
    { id: "pt-BR", state: "failed", problem: "there is no connection" },
  ])
  expect(screen.getByRole("alert").textContent).toBe(
    "Spelling is not checked, as there is no dictionary for Portuguese: there is no connection.",
  )
  await userEvent.click(screen.getByRole("button", { name: "Try again" }))
  expect(spelling.retry).toHaveBeenCalledOnce()

  become([{ id: "en-US", state: "ready" }])
  expect(screen.queryByRole("alert")).toBeNull()
})
