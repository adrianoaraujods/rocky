import type { Client } from "@rocky/client"
import { describe, expect, it } from "vitest"

import { vaultFileReader } from "./vault-files.ts"

/**
 * The smallest client the reader touches: `readFile`. The reader never
 * calls anything else, so the rest of the interface is filler.
 */
function fakeClient(answers: Record<string, Uint8Array | null>): {
  asked: string[]
  client: Client
} {
  const asked: string[] = []
  const client = {
    readFile: async (path: string) => {
      asked.push(path)
      return answers[path] ?? null
    },
  }
  return { asked, client: client as unknown as Client }
}

describe("vaultFileReader", () => {
  it("answers null for every request while no client is set", async () => {
    const reader = vaultFileReader()

    expect(await reader.read({ kind: "source", path: "/lib.typ" })).toBeNull()
    expect(await reader.read({ kind: "file", path: "/logo.png" })).toBeNull()
    expect(
      await reader.read({ kind: "package", spec: "@preview/x:1" }),
    ).toBeNull()
    expect(await reader.read({ kind: "font", family: "serif" })).toBeNull()
  })

  it("reads source and file requests from the client, without the leading slash", async () => {
    const bytes = new TextEncoder().encode("hello")
    const { asked, client } = fakeClient({
      "templates/lib.typ": bytes,
      "img/logo.png": bytes,
    })
    const reader = vaultFileReader()
    reader.setClient(client)

    expect(
      await reader.read({ kind: "source", path: "/templates/lib.typ" }),
    ).toBe(bytes)
    expect(await reader.read({ kind: "file", path: "/img/logo.png" })).toBe(
      bytes,
    )
    expect(asked).toEqual(["templates/lib.typ", "img/logo.png"])
  })

  it("answers null when the client does not have the file", async () => {
    const reader = vaultFileReader()
    reader.setClient(fakeClient({}).client)

    expect(await reader.read({ kind: "source", path: "/gone.typ" })).toBeNull()
  })

  it("answers null for package and font requests even with a client", async () => {
    const { asked, client } = fakeClient({})
    const reader = vaultFileReader()
    reader.setClient(client)

    expect(
      await reader.read({ kind: "package", spec: "@preview/x:1" }),
    ).toBeNull()
    expect(await reader.read({ kind: "font", family: "serif" })).toBeNull()
    expect(asked).toEqual([])
  })

  it("answers null again after the client is cleared", async () => {
    const reader = vaultFileReader()
    reader.setClient(fakeClient({ "lib.typ": new Uint8Array() }).client)
    reader.setClient(null)

    expect(await reader.read({ kind: "source", path: "/lib.typ" })).toBeNull()
  })
})
