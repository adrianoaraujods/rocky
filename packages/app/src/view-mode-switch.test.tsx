import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"

import type { ViewMode } from "./view-mode.ts"
import { ViewModeSwitch } from "./view-mode-switch.tsx"

afterEach(cleanup)

it("offers the modes a document type has, marking the one in use", async () => {
  const onChange = vi.fn<(mode: ViewMode) => void>()
  render(
    <ViewModeSwitch
      mode="live"
      modes={["live", "source"]}
      onChange={onChange}
    />,
  )
  const buttons = screen.getAllByRole("button")
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
    "Live preview",
    "Source",
  ])
  expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual([
    "true",
    "false",
  ])
  // Every icon button says what it does on hover.
  expect(buttons[1]?.title).toBe("Source")

  await userEvent.click(buttons[1]!)
  expect(onChange).toHaveBeenCalledWith("source")
})
