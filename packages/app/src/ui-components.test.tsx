/** The shared components of `@rocky/ui`, which has no test runner of its own. */
import { AppDialog } from "@rocky/ui/components/dialog"
import { Switch } from "@rocky/ui/components/switch"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useRef, useState } from "react"
import { afterEach, describe, expect, it } from "vitest"

afterEach(cleanup)

function DialogHost() {
  const [open, setOpen] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <AppDialog
        open={open}
        onOpenChange={setOpen}
        title="Example"
        initialFocus={field}
      >
        <input ref={field} aria-label="Field" />
      </AppDialog>
    </>
  )
}

describe("AppDialog", () => {
  it("focuses what it is told to and gives focus back on Escape", async () => {
    const user = userEvent.setup()
    render(<DialogHost />)
    const opener = screen.getByRole("button", { name: "Open" })
    await user.click(opener)

    expect(screen.getByRole("dialog", { name: "Example" })).toBeTruthy()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Field")),
    )
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })
})

function SwitchHost({ disabled }: { disabled?: boolean }) {
  const [on, setOn] = useState(false)
  return (
    <Switch
      aria-label="Example"
      checked={on}
      disabled={disabled}
      onCheckedChange={setOn}
    />
  )
}

describe("Switch", () => {
  it("turns on and off with a click or the space bar", async () => {
    const user = userEvent.setup()
    render(<SwitchHost />)
    const toggle = screen.getByRole("switch", { name: "Example" })
    await user.click(toggle)
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    await user.keyboard(" ")
    expect(toggle.getAttribute("aria-checked")).toBe("false")
  })

  it("does nothing when disabled", async () => {
    const user = userEvent.setup()
    render(<SwitchHost disabled />)
    await user.click(screen.getByRole("switch"))
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe(
      "false",
    )
  })
})
