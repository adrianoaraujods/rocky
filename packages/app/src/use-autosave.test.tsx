import { act, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { FileChangedError } from "@rocky/client"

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
  expect(write).toHaveBeenLastCalledWith("a.md", "unsaved text", undefined)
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
  expect(write).toHaveBeenCalledExactlyOnceWith("b.md", "text", undefined)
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
  expect(write).toHaveBeenCalledExactlyOnceWith("b.md", "[[B]] text", "[[B]]")
})

/** A file that refuses a save made on anything but the text it has. */
function sharedFile(text: string) {
  const file = { text }
  const write = vi.fn<
    (path: string, text: string, base?: string) => Promise<void>
  >(async (_path, next, base) => {
    if (base !== undefined && base !== file.text)
      throw new FileChangedError(file.text)
    file.text = next
  })
  return { file, write }
}

it("a save made on an older text is made again with what changed", async () => {
  const { file, write } = sharedFile("one\ntwo\n")
  const onSaved = vi.fn<(path: string, text: string) => void>()
  const { result } = renderHook(() =>
    useAutosave({ path: "a.md", write, onSaved }),
  )
  act(() => result.current.opened("one\ntwo\n"))
  // Another window saves first.
  file.text = "one\ntwo there\n"
  act(() => result.current.edit("one here\ntwo\n"))
  await act(async () => result.current.flush())
  expect(file.text).toBe("one here\ntwo there\n")
  expect(result.current.status).toBe("saved")
  expect(result.current.unsaved()).toBe(false)
  expect(onSaved).toHaveBeenLastCalledWith("a.md", "one here\ntwo there\n")
})

it("two saves on their way both follow a change made elsewhere", async () => {
  const { file, write } = sharedFile("one\ntwo\nthree\n")
  const { result } = renderHook(() => useAutosave({ path: "a.md", write }))
  act(() => result.current.opened("one\ntwo\nthree\n"))
  file.text = "one\ntwo\nthree there\n"
  await act(async () => {
    result.current.edit("one here\ntwo\nthree\n")
    const first = result.current.flush()
    result.current.edit("one here\ntwo here\nthree\n")
    await Promise.all([first, result.current.flush()])
  })
  await act(async () => result.current.flush())
  expect(file.text).toBe("one here\ntwo here\nthree there\n")
})

it("the last save of an editor that closes keeps what changed too", async () => {
  const { file, write } = sharedFile("one\ntwo\n")
  const { result, unmount } = renderHook(() =>
    useAutosave({ path: "a.md", write }),
  )
  act(() => result.current.opened("one\ntwo\n"))
  file.text = "one\ntwo there\n"
  act(() => result.current.edit("one here\ntwo\n"))
  unmount()
  await act(async () => {})
  expect(file.text).toBe("one here\ntwo there\n")
})

it("the last save of a file left for another merges in its own file", async () => {
  const { file, write } = sharedFile("one\ntwo\n")
  const { result, rerender } = renderHook(
    ({ path }) => useAutosave({ path, write }),
    { initialProps: { path: "a.md" } },
  )
  act(() => result.current.opened("one\ntwo\n"))
  file.text = "one\ntwo there\n"
  act(() => result.current.edit("one here\ntwo\n"))
  rerender({ path: "b.md" })
  act(() => result.current.opened("other"))
  await act(async () => {})
  expect(file.text).toBe("one here\ntwo there\n")
  expect(write).toHaveBeenLastCalledWith(
    "a.md",
    "one here\ntwo there\n",
    "one\ntwo there\n",
  )
  expect(result.current.text()).toBe("other")
})

it("a file read again keeps the edits not saved, and those saved meanwhile", async () => {
  const { file, write } = sharedFile("one\ntwo\n")
  const { result } = renderHook(() => useAutosave({ path: "a.md", write }))
  act(() => result.current.opened("one\ntwo\n"))
  act(() => result.current.edit("one here\ntwo\n"))
  const answers: ((text: string) => void)[] = []
  const read = vi
    .fn<(path: string) => Promise<string>>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answers.push(resolve)
        }),
    )
    .mockImplementation(async () => file.text)
  const reading = result.current.reread(read)
  await act(async () => {})
  await act(async () => result.current.flush())
  // What was read is older than the save made meanwhile.
  await act(async () => {
    answers[0]("one\ntwo\n")
    await reading
  })
  expect(read).toHaveBeenCalledTimes(2)
  expect(result.current.text()).toBe("one here\ntwo\n")

  file.text = "one here\ntwo there\n"
  act(() => result.current.edit("one here too\ntwo\n"))
  await act(async () => result.current.reread(read))
  expect(result.current.text()).toBe("one here too\ntwo there\n")
})

it("the last save of a file left for another tells why it failed", async () => {
  const { file, write } = sharedFile("one\ntwo\n")
  const onLeave =
    vi.fn<
      (path: string, text: string, saved: Promise<string | undefined>) => void
    >()
  const { result, rerender } = renderHook(
    ({ path }) => useAutosave({ path, write, onLeave }),
    { initialProps: { path: "a.md" } },
  )
  act(() => result.current.opened("one\ntwo\n"))
  file.text = "one\ntwo there\n"
  act(() => result.current.edit("one here\ntwo\n"))
  // The save finds the change, and the one with both cannot be made.
  write
    .mockRejectedValueOnce(new FileChangedError(file.text))
    .mockRejectedValueOnce(new Error("disk full"))
  // Under way already as the file is left.
  act(() => void result.current.flush())
  rerender({ path: "b.md" })
  act(() => result.current.opened("other"))
  await act(async () => {})
  expect(onLeave).toHaveBeenCalledExactlyOnceWith(
    "a.md",
    "one here\ntwo\n",
    expect.any(Promise),
  )
  expect(await onLeave.mock.calls[0][2]).toContain("disk full")
  // The file shown now has nothing to do with it.
  expect(result.current.status).toBe("idle")
  expect(result.current.text()).toBe("other")
})

it("a save refused after its file was left for another is told of too", async () => {
  const write = vi.fn<Write>().mockRejectedValue(new Error("disk full"))
  const onLeave =
    vi.fn<
      (path: string, text: string, saved: Promise<string | undefined>) => void
    >()
  const { result, rerender } = renderHook(
    ({ path }) => useAutosave({ path, write, onLeave }),
    { initialProps: { path: "a.md" } },
  )
  act(() => result.current.opened("one"))
  act(() => result.current.edit("one here"))
  rerender({ path: "b.md" })
  act(() => result.current.opened("other"))
  expect(await onLeave.mock.calls[0][2]).toContain("disk full")
  expect(result.current.status).toBe("idle")
})
