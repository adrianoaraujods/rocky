import { cleanup, render, screen, waitFor } from "@testing-library/react"
import type { Engine } from "@rocky/engine"
import { afterEach, expect, it } from "vitest"

import { NoteEditor } from "./note-editor.tsx"

afterEach(cleanup)

it("still opens the text when the renderer cannot start, and says so", async () => {
  const engine: Engine = {
    compile: async () => ({ frames: [], defs: null, diagnostics: [] }),
    highlight: async () => [],
    complete: async () => null,
    hover: async () => null,
    configure: async () => {
      throw new Error("worker lost")
    },
    invalidate: async () => {},
    dispose() {},
  }
  render(
    <NoteEditor
      engine={engine}
      title="Ideas"
      path="Ideas.typ"
      text="Some words"
      theme="light"
    />,
  )
  expect((await screen.findByRole("alert")).textContent).toContain(
    "worker lost",
  )
  await waitFor(() =>
    expect(
      screen.getByRole("textbox", { name: "Ideas source" }).textContent,
    ).toContain("Some words"),
  )
})
