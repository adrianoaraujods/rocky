import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { afterEach, describe, expect, it } from "vitest"

import type { SidebarEdge } from "./layout.ts"
import { SidebarView } from "./sidebar-view.tsx"

afterEach(cleanup)

function Harness({
  edge = "left",
  narrow = false,
  shortcut = "Ctrl+B",
}: {
  edge?: SidebarEdge
  narrow?: boolean
  shortcut?: string
}) {
  const [collapsed, setCollapsed] = useState(false)
  return (
    <SidebarView
      edge={edge}
      sidebar={{ panels: [{ id: "a", tabs: [] }], collapsed, size: 333 }}
      mainColumns={1}
      shortcut={shortcut}
      narrow={narrow}
      drawerOpen={false}
      onToggleCollapsed={() => setCollapsed((now) => !now)}
      onResize={() => {}}
      onOpenDrawer={() => {}}
      onCloseDrawer={() => {}}
    >
      <input aria-label="Draft" />
    </SidebarView>
  )
}

describe("a sidebar's handle", () => {
  it("says what it does and its keybind, open and collapsed", async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const handle = screen.getByRole("button", { name: "Collapse sidebar" })
    expect(handle.title).toBe("Collapse sidebar (Ctrl+B)")
    expect(handle.getAttribute("aria-keyshortcuts")).toBe("Control+B")
    expect(handle.getAttribute("aria-expanded")).toBe("true")

    await user.click(handle)
    expect(handle.title).toBe("Expand sidebar (Ctrl+B)")
    expect(handle.getAttribute("aria-expanded")).toBe("false")
  })

  it("is one button that keeps the focus, so a second press undoes the first", async () => {
    const user = userEvent.setup()
    render(<Harness edge="right" />)
    const handle = screen.getByRole("button", {
      name: "Collapse right sidebar",
    })
    handle.focus()
    await user.keyboard("{Enter}")
    expect(document.activeElement).toBe(handle)
    expect(handle.getAttribute("aria-label")).toBe("Expand right sidebar")
    await user.keyboard("{Enter}")
    expect(screen.getByRole("button", { name: "Collapse right sidebar" })).toBe(
      handle,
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

  it("opens a drawer on a narrow screen, which cannot be resized", () => {
    render(<Harness narrow />)
    expect(screen.getByRole("button", { name: "Open sidebar" })).toBeTruthy()
    expect(screen.queryByRole("separator")).toBeNull()
  })
})
