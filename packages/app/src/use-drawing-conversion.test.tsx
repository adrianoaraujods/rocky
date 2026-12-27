import type { Client, DrawingConversion } from "@rocky/client"
import { act, renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import type { OpenEditor } from "./use-autosave.ts"
import { useDrawingConversion } from "./use-drawing-conversion.ts"
import type { TabSaves } from "./use-tab-saves.ts"

const NOTE = `---
excalidraw-plugin: parsed
---
## Drawing
\`\`\`json
{"type":"excalidraw","elements":[]}
\`\`\`
`
const PLAN: DrawingConversion = {
  path: "Plan.excalidraw",
  rewrites: [],
  parts: [],
}

function start(
  more: Partial<Client> = {},
  editors: Partial<OpenEditor>[] = [],
) {
  const convertDrawing = vi.fn<Client["convertDrawing"]>(
    async () => "Plan.excalidraw",
  )
  const client = {
    contentHash: async () => "h1",
    readFile: async () => new TextEncoder().encode(NOTE),
    readProperties: async () => ({
      properties: [],
      title: null,
      header: null,
      error: null,
    }),
    writeProperties: async (text: string) => text,
    drawingConversion: async () => PLAN,
    convertDrawing,
    ...more,
  } as unknown as Client
  const onConverted = vi.fn<() => Promise<void>>(async () => {})
  const { result } = renderHook(() =>
    useDrawingConversion({
      client,
      moving: { current: undefined },
      saves: {
        flushFor: async () => {},
        flushPages: async () => {},
        affectedBy: () => ({ editors, frames: [], linked: [] }),
      } as unknown as TabSaves,
      whileMoving: (_path, run) => run(),
      onConverted,
    }),
  )
  return { result, convertDrawing: client.convertDrawing, onConverted }
}

describe("asking to convert a drawing", () => {
  it("does so once the user agrees", async () => {
    const { result, convertDrawing, onConverted } = start()
    await act(() => result.current.ask("Plan.md"))
    expect(result.current.asked).toMatchObject({ plan: PLAN })
    expect(convertDrawing).not.toHaveBeenCalled()
    await act(() => result.current.convert())
    expect(convertDrawing).toHaveBeenCalledWith(
      "Plan.md",
      "h1",
      expect.stringContaining('"type": "excalidraw"'),
    )
    expect(onConverted).toHaveBeenCalledWith("Plan.md", "Plan.excalidraw")
    expect(result.current.asked).toBeUndefined()
  })

  it("is refused while a note has edits that do not save", async () => {
    let error: string | undefined = "disk full"
    const editor = {
      name: "Uses",
      saveError: () => error,
      unsaved: () => error !== undefined,
      settled: async () => false,
    }
    const { result, convertDrawing } = start({}, [editor])
    await act(() => result.current.ask("Plan.md"))
    expect(result.current.asked?.problem).toContain("Uses could not be saved")
    expect(result.current.asked?.plan).toBeUndefined()

    // It fails only once the user has agreed.
    error = undefined
    await act(() => result.current.ask("Plan.md"))
    error = "disk full"
    await act(() => result.current.convert())
    expect(result.current.asked?.problem).toContain("disk full")
    expect(convertDrawing).not.toHaveBeenCalled()
  })

  it("tells why a conversion failed, and can try again", async () => {
    const failing = vi
      .fn<Client["convertDrawing"]>()
      .mockRejectedValueOnce(new Error("no space left"))
      .mockResolvedValueOnce("Plan.excalidraw")
    const { result, onConverted } = start({ convertDrawing: failing })
    await act(() => result.current.ask("Plan.md"))
    await act(() => result.current.convert())
    expect(result.current.asked).toMatchObject({ plan: PLAN })
    expect(result.current.asked?.problem).toContain("no space left")
    expect(onConverted).not.toHaveBeenCalled()
    await act(() => result.current.convert())
    await waitFor(() => expect(onConverted).toHaveBeenCalledOnce())
  })

  it("asks again when the links are no longer those it told of", async () => {
    const parts = [{ note: "Uses.md", target: "Plan#^frame=a1" }]
    const plans = [PLAN, { ...PLAN, parts }, { ...PLAN, parts }]
    const { result, convertDrawing } = start({
      drawingConversion: async () => plans.shift() ?? PLAN,
    })
    await act(() => result.current.ask("Plan.md"))
    await act(() => result.current.convert())
    expect(convertDrawing).not.toHaveBeenCalled()
    expect(result.current.asked?.plan?.parts).toEqual(parts)
    expect(result.current.asked?.problem).toContain("changed meanwhile")
  })

  it("forgets one that was given up while it was read", async () => {
    let read: ((hash: string) => void) | undefined
    const { result } = start({
      contentHash: () => new Promise((resolve) => (read = resolve)),
    })
    let asking: Promise<void> | undefined
    act(() => void (asking = result.current.ask("Plan.md")))
    await waitFor(() => expect(result.current.asked).toBeDefined())
    act(() => result.current.cancel())
    read?.("h1")
    await act(() => asking)
    expect(result.current.asked).toBeUndefined()
  })
})
