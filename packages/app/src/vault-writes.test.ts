import type { Client, VaultDelta } from "@rocky/client"
import { describe, expect, it, vi } from "vitest"

import { vaultWrites } from "./vault-writes.ts"

const delta = (change: Partial<VaultDelta>): VaultDelta => ({
  added: [],
  changed: [],
  removed: [],
  ...change,
})

function setup(calls: Partial<Client>) {
  const writes = vaultWrites()
  const told: VaultDelta[] = []
  const stop = writes.subscribe((change) => told.push(change))
  return { writes, told, stop, client: writes.through(calls as Client) }
}

describe("vaultWrites", () => {
  it("tells of a write once it is done, and not of one that failed", async () => {
    let finish: (() => void) | undefined
    const { client, told, stop } = setup({
      writeFile: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
      trash: () => Promise.reject(new Error("no")),
      restore: async () => "Old/A.typ",
      readNote: async () => "untouched",
    })
    const written = client.writeFile("a.csv", "1")
    expect(told).toEqual([])
    finish?.()
    await written
    expect(told).toEqual([delta({ changed: ["a.csv"] })])

    await expect(client.trash("a.csv")).rejects.toThrow("no")
    expect(await client.readNote("a.typ")).toBe("untouched")
    expect(told).toHaveLength(1)

    expect(await client.restore(".rocky/trash/A.typ")).toBe("Old/A.typ")
    expect(told[1]).toEqual(delta({ added: ["Old/A.typ"] }))
    stop()
    await client.restore(".rocky/trash/A.typ")
    expect(told).toHaveLength(2)
  })

  it("tells of a renamed folder note as of its folder, and of no rename to the same name", async () => {
    const { client, told } = setup({
      rename: async (path, name) =>
        path === "Work/Work.typ" ? `${name}/${name}.typ` : path,
    })
    await client.rename("Work/Work.typ", "Job")
    await client.rename("A.typ", "A")
    expect(told).toEqual([delta({ added: ["Job"], removed: ["Work"] })])
  })

  it("tells of the notes whose links were to be updated even if some could not be", async () => {
    const { client, told } = setup({
      applyLinkRewrites: () => Promise.reject(new Error("some")),
    })
    const rewrites = [{ note: "A.typ" }, { note: "B.typ" }] as Parameters<
      Client["applyLinkRewrites"]
    >[0]
    await expect(client.applyLinkRewrites(rewrites)).rejects.toThrow("some")
    expect(told).toEqual([delta({ changed: ["A.typ", "B.typ"] })])
  })

  it("tells of a converted drawing and the notes whose links it updated", async () => {
    const rewrites = [{ note: "A.typ" }]
    const { client, told } = setup({
      drawingConversion: async () =>
        ({ path: "P.excalidraw", rewrites, parts: [] }) as never,
      convertDrawing: async () => "P.excalidraw",
    })
    await client.convertDrawing("P.md", "h1", "{}")
    expect(told).toEqual([
      delta({ removed: ["P.md"], added: ["P.excalidraw"], changed: ["A.typ"] }),
    ])
  })

  it("tells of what was written while held as one, on release", async () => {
    const { client, told, writes } = setup({
      writeNote: async () => {},
      moveTo: async (path, folder) => `${folder}/${path}`,
    })
    writes.hold()
    await client.moveTo("a.csv", "data")
    await client.writeNote("Home.typ", "")
    expect(told).toEqual([])
    writes.release()
    expect(told).toEqual([
      { added: ["data/a.csv"], changed: ["Home.typ"], removed: ["a.csv"] },
    ])
  })

  it("tells of every file as another vault is opened", async () => {
    const { client, told } = setup({ openVault: async () => {} })
    await client.openVault({ kind: "browser", name: "Other" })
    expect(told).toEqual([delta({ removed: [""] })])
  })

  it("does not fail a write that could not be shown", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue()
    const { client, told, writes } = setup({ removeClone: async () => {} })
    writes.subscribe(() => {
      throw new Error("broken view")
    })
    await client.removeClone("A.typ", "Work")
    expect(told).toEqual([delta({ changed: ["A.typ", "Work/.rocky.json"] })])
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
