import { act, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useAutosave } from "./use-autosave.ts"

type Write = (path: string, text: string) => Promise<void>

it("retries an edit after a failed save", async () => {
  const write = vi
    .fn<Write>()
    .mockRejectedValueOnce(new Error("denied"))
    .mockResolvedValue(undefined)
  const { result } = renderHook(() => useAutosave({ path: "a.md", write }))
  act(() => result.current.edit("unsaved text"))
  await act(async () => result.current.flush())
  expect(result.current.status).toBe("failed")
  expect(result.current.saveError()).toContain("denied")
  await act(async () => result.current.flush())
  expect(write).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenLastCalledWith("a.md", "unsaved text")
  expect(result.current.status).toBe("saved")
  expect(result.current.saveError()).toBeUndefined()
})

it("saves nothing while it is held, and then where the file is", async () => {
  const write = vi.fn<Write>().mockResolvedValue(undefined)
  const { result, unmount } = renderHook(() =>
    useAutosave({ path: "a.md", write }),
  )
  await act(async () => result.current.hold())
  act(() => result.current.edit("text"))
  await act(async () => result.current.flush())
  expect(write).not.toHaveBeenCalled()
  act(() => result.current.moveTo("b.md"))
  act(() => result.current.release())
  unmount()
  expect(write).toHaveBeenCalledExactlyOnceWith("b.md", "text")
})

it("waits, as it is held, for the save under way", async () => {
  const landing: (() => void)[] = []
  const write = vi.fn<Write>(
    () =>
      new Promise((resolve) => {
        landing.push(resolve)
      }),
  )
  const { result } = renderHook(() => useAutosave({ path: "a.md", write }))
  act(() => result.current.edit("text"))
  act(() => void result.current.flush())
  let holding = true
  const held = result.current.hold().then(() => {
    holding = false
  })
  await act(async () => {})
  expect(holding).toBe(true)
  landing[0]()
  await act(async () => held)
  expect(result.current.fileText()).toBe("text")
})

it("an owner that unmounts while held saves where the file goes", async () => {
  const write = vi.fn<Write>().mockResolvedValue(undefined)
  const onLeave =
    vi.fn<
      (path: string, text: string, saved: Promise<string | undefined>) => void
    >()
  const { result, unmount } = renderHook(() =>
    useAutosave({ path: "a.md", write, onLeave }),
  )
  const { current: save } = result
  act(() => save.opened("[[A]]"))
  await act(async () => save.hold())
  act(() => save.edit("[[A]] text"))
  unmount()
  await act(async () => {})
  expect(write).not.toHaveBeenCalled()
  save.moveTo("b.md")
  save.rebased("[[B]]", "links")
  save.release()
  expect(await onLeave.mock.calls[0][2]).toBeUndefined()
  expect(write).toHaveBeenCalledExactlyOnceWith("b.md", "[[B]] text")
})
