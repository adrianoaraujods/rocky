import { describe, expect, it, vi } from "vitest"
import { createTauriSelectedFiles, type Invoke } from "./tauri.ts"

describe("selected files", () => {
  it("passes only the selected handle and preserves binary bytes", async () => {
    const invoke = vi.fn<
      (command: string, args?: Record<string, unknown>) => Promise<unknown>
    >(async (command: string) => {
      if (command === "pick_file") return { id: "7", name: "a.pdf" }
      if (command === "read_selected_file")
        return new Uint8Array([0, 255]).buffer
    })
    const host = createTauriSelectedFiles(invoke as Invoke)
    expect(await host.pick()).toEqual({ id: "7", name: "a.pdf" })
    expect(await host.read("7")).toEqual(new Uint8Array([0, 255]))
    await host.write("7", new Uint8Array([0, 255]))
    await host.open("7")
    expect(invoke.mock.calls).toEqual([
      ["pick_file"],
      ["read_selected_file", { id: "7" }],
      ["write_selected_file", { id: "7", bytes: [0, 255] }],
      ["open_selected_file", { id: "7" }],
    ])
  })
})
