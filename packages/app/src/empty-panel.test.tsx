import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { EmptyPanel } from "./empty-panel.tsx"

afterEach(cleanup)

const nothing = {
  onNewNote: () => {},
  onQuickOpen: () => {},
  onCommandPalette: () => {},
  onSwitchVault: () => {},
}

describe("an empty panel", () => {
  it("runs its shortcuts and shows the keybinds they have now", async () => {
    const user = userEvent.setup()
    const onCommandPalette = vi.fn<() => void>()
    render(
      <EmptyPanel
        {...nothing}
        hasVault
        keybinds={{ quickOpen: "Ctrl+J", commandPalette: "Ctrl+P" }}
        onCommandPalette={onCommandPalette}
      />,
    )
    const quickOpen = screen.getByRole("button", { name: "Quick open" })
    expect(quickOpen.querySelector("kbd")?.textContent).toBe("Ctrl+J")
    expect(quickOpen.getAttribute("aria-keyshortcuts")).toBe("Control+J")
    // No keybind, none shown.
    expect(
      screen.getByRole("button", { name: "New note" }).querySelector("kbd"),
    ).toBeNull()

    await user.click(screen.getByRole("button", { name: "Command palette" }))
    expect(onCommandPalette).toHaveBeenCalledOnce()
  })

  it("offers no quick open without a vault", () => {
    render(<EmptyPanel {...nothing} hasVault={false} />)
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Quick open" })
        .disabled,
    ).toBe(true)
  })
})
