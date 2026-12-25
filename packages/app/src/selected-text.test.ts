import { expect, it, vi } from "vitest"

import { writeSelectedText } from "./selected-text.ts"

const bytes = (text: string) => new TextEncoder().encode(text)

it("keeps the byte order mark a selected file has, and never adds one", async () => {
  const files = new Map<string, Uint8Array>([
    ["marked", bytes("\uFEFFone")],
    ["plain", bytes("one")],
  ])
  const selected = {
    read: vi.fn<(id: string) => Promise<Uint8Array>>(async (id) => {
      const found = files.get(id)
      if (!found) throw new Error("gone")
      return found
    }),
    write: async (id: string, written: Uint8Array) => {
      files.set(id, written)
    },
  }

  for (const id of ["marked", "plain", "gone"]) {
    await writeSelectedText(selected, id, "two")
    await writeSelectedText(selected, id, "three")
  }

  expect(files.get("marked")).toEqual(bytes("\uFEFFthree"))
  expect(files.get("plain")).toEqual(bytes("three"))
  expect(files.get("gone")).toEqual(bytes("three"))
})
