import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { NewTabPage } from "./new-tab-page.tsx"

afterEach(cleanup)

describe("a New tab's page", () => {
  it("runs its commands and shows the keybinds they have now", async () => {
    const user = userEvent.setup()
    const onRun = vi.fn<(id: string) => void>()
    const keys: Record<string, string> = {
      "quick-open": "Ctrl+J",
      "command-palette": "Ctrl+P",
    }
    render(<NewTabPage hasVault keybindOf={(id) => keys[id]} onRun={onRun} />)
    const quickOpen = screen.getByRole("button", { name: "Quick open" })
    expect(quickOpen.querySelector("kbd")?.textContent).toBe("Ctrl+J")
    expect(quickOpen.getAttribute("aria-keyshortcuts")).toBe("Control+J")
    // No keybind, none shown.
    expect(
      screen.getByRole("button", { name: "New note" }).querySelector("kbd"),
    ).toBeNull()

    await user.click(screen.getByRole("button", { name: "Command palette" }))
    expect(onRun.mock.calls).toEqual([["command-palette"]])
  })

  it("offers no quick open without a vault", () => {
    render(
      <NewTabPage
        hasVault={false}
        keybindOf={() => undefined}
        onRun={() => {}}
      />,
    )
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Quick open" })
        .disabled,
    ).toBe(true)
  })
})
