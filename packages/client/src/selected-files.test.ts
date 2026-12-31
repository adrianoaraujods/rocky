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

  it("asks where a new file goes, and tells whether it was saved", async () => {
    const invoke = vi.fn<
      (command: string, args?: Record<string, unknown>) => Promise<unknown>
    >(async () => false)
    const host = createTauriSelectedFiles(invoke as Invoke)
    expect(await host.saveAs?.("Plan.pdf", new Uint8Array([0, 255]))).toBe(
      false,
    )
    expect(invoke.mock.calls).toEqual([
      ["save_file_as", { name: "Plan.pdf", bytes: "AP8=" }],
    ])
  })

  it("serializes writes to a handle even after a failed write", async () => {
    let rejectFirst!: (reason: Error) => void
    const first = new Promise<void>((_, reject) => {
      rejectFirst = reject
    })
    const invoke = vi
      .fn<
        (command: string, args?: Record<string, unknown>) => Promise<unknown>
      >()
      .mockReturnValueOnce(first)
      .mockResolvedValue(undefined)
    const host = createTauriSelectedFiles(invoke as Invoke)
    const older = host.write("7", new Uint8Array([1]))
    const newer = host.write("7", new Uint8Array([2]))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
    const failure = older.catch((error: Error) => error.message)
    rejectFirst(new Error("failed"))
    expect(await failure).toBe("failed")
    await newer
    expect(invoke.mock.calls[1]).toEqual([
      "write_selected_file",
      { id: "7", bytes: [2] },
    ])
  })
})
