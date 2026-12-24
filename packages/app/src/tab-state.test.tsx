import { act, cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  LOADING_DELAY_MS,
  SaveFailure,
  TabError,
  TabLoading,
} from "./tab-state.tsx"
import { ToolbarSaveStatus } from "./tab-toolbar.tsx"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe("a loading tab", () => {
  it("says so only once the load takes a noticeable time", () => {
    vi.useFakeTimers()
    render(<TabLoading />)
    expect(screen.queryByRole("status")).toBeNull()

    act(() => vi.advanceTimersByTime(LOADING_DELAY_MS - 1))
    expect(screen.queryByRole("status")).toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByRole("status").textContent).toBe("Loading…")
  })
})

describe("a tab that cannot show its content", () => {
  it("says what happened and offers another try", async () => {
    const retry = vi.fn<() => void>()
    render(
      <TabError
        title="a.pdf could not be opened"
        detail="Why"
        onRetry={retry}
      />,
    )
    const alert = screen.getByRole("alert")
    expect(alert.textContent).toContain("a.pdf could not be opened")
    expect(alert.textContent).toContain("Why")

    await userEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(retry).toHaveBeenCalledOnce()
  })
})

describe("the save state", () => {
  it("is always in the toolbar, so it never moves the text", () => {
    const { rerender } = render(<ToolbarSaveStatus save={{ status: "idle" }} />)
    expect(screen.getByRole("status").textContent).toBe("")
    rerender(<ToolbarSaveStatus save={{ status: "unsaved" }} />)
    expect(screen.getByRole("status").textContent).toBe("Unsaved changes")
  })

  it("spells out a failed save and saves again on request", async () => {
    const retry = vi.fn<() => void>()
    const discard = vi.fn<() => void>()
    render(
      <SaveFailure
        save={{ status: "failed", error: "Error: disk full" }}
        onRetry={retry}
        onDiscard={discard}
      />,
    )
    expect(screen.getByRole("alert").textContent).toContain("disk full")
    expect(screen.getByRole("alert").textContent).toContain("still in this tab")
    await userEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(retry).toHaveBeenCalledOnce()
    expect(discard).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole("button", { name: "Discard" }))
    expect(discard).toHaveBeenCalledOnce()
  })
})
