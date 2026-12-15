import { act, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useAutosave } from "./use-autosave.ts"

it("retries an edit after a failed save", async () => {
  const write = vi
    .fn<(text: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error("denied"))
    .mockResolvedValue(undefined)
  const { result } = renderHook(() => useAutosave(write))
  act(() => result.current.edit("unsaved text"))
  await act(async () => result.current.flush())
  expect(result.current.status).toBe("failed")
  await act(async () => result.current.flush())
  expect(write).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenLastCalledWith("unsaved text")
  expect(result.current.status).toBe("saved")
})
