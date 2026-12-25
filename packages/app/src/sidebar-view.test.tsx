import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { afterEach, describe, expect, it } from "vitest"

import type { SidebarEdge } from "./layout.ts"
import { SidebarToggle } from "./sidebar-toggle.tsx"
import { SidebarView } from "./sidebar-view.tsx"

afterEach(cleanup)

function Harness({
  edge = "left",
  narrow = false,
}: {
  edge?: SidebarEdge
  narrow?: boolean
}) {
  const [collapsed, setCollapsed] = useState(false)
  return (
    <>
      {!narrow && (
        <SidebarToggle
          edge={edge}
          collapsed={collapsed}
          shortcut="Ctrl+B"
          onToggle={() => setCollapsed((now) => !now)}
        />
      )}
      <SidebarView
        edge={edge}
        sidebar={{ panels: [{ id: "a", tabs: [] }], collapsed, size: 333 }}
        mainColumns={1}
        narrow={narrow}
        drawerOpen={false}
        onResize={() => {}}
        onOpenDrawer={() => {}}
        onCloseDrawer={() => {}}
      >
        <input aria-label="Draft" />
      </SidebarView>
    </>
  )
}

describe("a sidebar's toggle", () => {
  it("says what it does and its keybind, open and collapsed", async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const toggle = screen.getByRole("button", { name: "Collapse sidebar" })
    expect(toggle.title).toBe("Collapse sidebar (Ctrl+B)")
    expect(toggle.getAttribute("aria-keyshortcuts")).toBe("Control+B")
    expect(toggle.getAttribute("aria-expanded")).toBe("true")

    await user.click(toggle)
    expect(toggle.title).toBe("Expand sidebar (Ctrl+B)")
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
  })

  it("is one button that keeps the focus, so a second press undoes the first", async () => {
    const user = userEvent.setup()
    render(<Harness edge="right" />)
    const toggle = screen.getByRole("button", {
      name: "Collapse right sidebar",
    })
    toggle.focus()
    await user.keyboard("{Enter}")
    expect(document.activeElement).toBe(toggle)
    expect(toggle.getAttribute("aria-label")).toBe("Expand right sidebar")
    await user.keyboard("{Enter}")
    expect(screen.getByRole("button", { name: "Collapse right sidebar" })).toBe(
      toggle,
    )
  })

  it("keeps the content mounted while collapsed, and drops the divider", async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const draft = screen.getByRole("textbox", { name: "Draft" })
    await user.type(draft, "kept")
    expect(
      screen.getByRole("separator", { name: "Resize left sidebar" }),
    ).toBeTruthy()

    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }))
    expect(screen.queryByRole("textbox", { name: "Draft" })).toBeNull()
    expect(screen.queryByRole("separator")).toBeNull()

    await user.click(screen.getByRole("button", { name: "Expand sidebar" }))
    expect(screen.getByRole("textbox", { name: "Draft" })).toBe(draft)
    expect((draft as HTMLInputElement).value).toBe("kept")
  })

  it("is a drawer on a narrow screen: nothing to resize", () => {
    render(<Harness narrow />)
    expect(screen.queryByRole("button")).toBeNull()
    expect(screen.queryByRole("separator")).toBeNull()
  })
})
