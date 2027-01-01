import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { NewTabPage } from "./new-tab-page.tsx"

afterEach(cleanup)

const page = (offered: boolean) => (
  <NewTabPage
    hasVault
    offers={(id) => offered || id !== "new-from-template"}
    keybindOf={() => undefined}
    onRun={() => {}}
  />
)

describe("a New tab's page", () => {
  it("runs its commands and shows the keybinds they have now", async () => {
    const user = userEvent.setup()
    const onRun = vi.fn<(id: string) => void>()
    const keys: Record<string, string> = {
      "quick-open": "Ctrl+J",
      "command-palette": "Ctrl+P",
    }
    render(
      <NewTabPage
        hasVault
        offers={() => true}
        keybindOf={(id) => keys[id]}
        onRun={onRun}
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
    expect(onRun.mock.calls).toEqual([["command-palette"]])
  })

  it("offers templates only when the vault has them", () => {
    const { rerender } = render(page(true))
    expect(
      screen.getByRole("button", { name: "New from template…" }),
    ).toBeTruthy()
    rerender(page(false))
    expect(
      screen.queryByRole("button", { name: "New from template…" }),
    ).toBeNull()
    expect(screen.getByRole("button", { name: "New note" })).toBeTruthy()
  })

  it("offers no quick open without a vault", () => {
    render(
      <NewTabPage
        hasVault={false}
        offers={() => true}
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
