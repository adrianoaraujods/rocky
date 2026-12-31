/** The shared components of `@rocky/ui`, which has no test runner of its own. */
import {
  ContextMenu,
  ContextMenuItem,
  ContextSubmenu,
  DropdownMenu,
} from "@rocky/ui/components/context-menu"
import { AppDialog, type AppDialogProps } from "@rocky/ui/components/dialog"
import { Switch } from "@rocky/ui/components/switch"
import { Tooltip } from "@rocky/ui/components/tooltip"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useRef, useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(Element.prototype, "getAnimations")
})

function DialogHost({
  finalFocus,
  onClosing,
}: {
  finalFocus?: AppDialogProps["finalFocus"]
  /** Called once the dialog is closing, before it has left the page. */
  onClosing?: () => void
}) {
  const [open, setOpen] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <input aria-label="Note" />
      <AppDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          // React renders the change in a microtask of its own first.
          if (!next && onClosing) queueMicrotask(onClosing)
        }}
        title="Example"
        initialFocus={field}
        finalFocus={finalFocus}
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

  it.each<[string, AppDialogProps["finalFocus"]]>([
    ["nothing", undefined],
    ["a function", () => true],
  ])(
    "leaves focus where the user took it while closing, told %s of where it goes",
    async (_told, finalFocus) => {
      // As in a browser, where a dialog stays at least until the next frame;
      // jsdom has no animations to wait for, and removes it at once.
      Object.defineProperty(Element.prototype, "getAnimations", {
        value: () => [],
        configurable: true,
      })
      const user = userEvent.setup()
      const onClosing = vi.fn<() => void>(() => {
        expect(screen.getByLabelText("Field")).toBeTruthy()
        screen.getByLabelText("Note").focus()
      })
      render(<DialogHost finalFocus={finalFocus} onClosing={onClosing} />)
      await user.click(screen.getByRole("button", { name: "Open" }))
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByLabelText("Field")),
      )
      await user.keyboard("{Escape}")
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
      // Focus is given back just after the dialog has left the page.
      await new Promise((resolve) => setTimeout(resolve))
      expect(onClosing).toHaveBeenCalledOnce()
      expect(document.activeElement).toBe(screen.getByLabelText("Note"))
    },
  )
})

function MenuHost({
  kind,
  onClosing,
  onPick,
}: {
  kind: "context" | "dropdown"
  /** Called when the item of the submenu is picked. */
  onPick?: () => void
  /** Called once the menu is closing, before it has left the page. */
  onClosing?: () => void
}) {
  const [open, setOpen] = useState(false)
  const row = useRef<HTMLButtonElement>(null)
  const menu = {
    open,
    onOpenChange: (next: boolean) => {
      setOpen(next)
      // React renders the change in a microtask of its own first.
      if (!next && onClosing) queueMicrotask(onClosing)
    },
    children: (
      <>
        <ContextMenuItem>Rename</ContextMenuItem>
        <ContextSubmenu label="Copy path">
          <ContextMenuItem onClick={onPick}>From vault folder</ContextMenuItem>
        </ContextSubmenu>
      </>
    ),
  }
  return (
    <>
      <input aria-label="Note" />
      {kind === "context" ? (
        <>
          <button type="button" ref={row} onClick={() => setOpen(true)}>
            Open
          </button>
          <ContextMenu
            {...menu}
            label="Row"
            anchor={{ x: 0, y: 0 }}
            finalFocus={() => row.current}
          />
        </>
      ) : (
        <DropdownMenu
          {...menu}
          trigger={<button type="button">Open</button>}
          finalFocus={() => true}
        />
      )}
    </>
  )
}

const focused = () => document.activeElement?.textContent

describe.each(["context", "dropdown"] as const)("a %s menu", (kind) => {
  async function openAndClose(onClosing?: () => void) {
    // As for the dialog: a menu stays at least until the next frame.
    Object.defineProperty(Element.prototype, "getAnimations", {
      value: () => [],
      configurable: true,
    })
    const user = userEvent.setup()
    render(<MenuHost kind={kind} onClosing={onClosing} />)
    await user.click(screen.getByRole("button", { name: "Open" }))
    const menu = await screen.findByRole("menu")
    await waitFor(() =>
      expect(menu.contains(document.activeElement)).toBe(true),
    )
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    await new Promise((resolve) => setTimeout(resolve))
  }

  it("gives focus back when it closes", async () => {
    await openAndClose()
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Open" }),
    )
  })

  it("has submenus that work with only the keyboard, and gives focus back after them", async () => {
    const onPick = vi.fn<() => void>()
    const user = userEvent.setup()
    render(<MenuHost kind={kind} onPick={onPick} />)
    const button = screen.getByRole("button", { name: "Open" })
    await user.click(button)
    await screen.findByRole("menu")
    await user.keyboard("{ArrowDown}")
    await waitFor(() => expect(focused()).toBe("Rename"))
    await user.keyboard("{ArrowDown}{ArrowRight}")
    await screen.findByRole("menu", { name: "Copy path" })
    await waitFor(() => expect(focused()).toBe("From vault folder"))
    await user.keyboard("{ArrowLeft}")
    await waitFor(() => expect(focused()).toBe("Copy path"))
    expect(screen.getAllByRole("menu")).toHaveLength(1)

    await user.keyboard("{ArrowRight}")
    await waitFor(() => expect(focused()).toBe("From vault folder"))
    await user.keyboard("{Enter}")
    expect(onPick).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it("leaves focus where the user took it while closing", async () => {
    const onClosing = vi.fn<() => void>(() => {
      expect(screen.getByRole("menu")).toBeTruthy()
      screen.getByLabelText("Note").focus()
    })
    await openAndClose(onClosing)
    expect(onClosing).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(screen.getByLabelText("Note"))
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

describe("Tooltip", () => {
  it("goes away on Escape, which still reaches what is around it", async () => {
    const user = userEvent.setup()
    const heard = vi.fn<(prevented: boolean) => void>()
    const listen = (event: KeyboardEvent) => heard(event.defaultPrevented)
    window.addEventListener("keydown", listen)
    render(
      <Tooltip content="More about it">
        <button type="button">Tab</button>
      </Tooltip>,
    )
    await user.hover(screen.getByRole("button"))
    await screen.findByRole("tooltip", undefined, { timeout: 2000 })
    await user.keyboard("{Escape}")
    window.removeEventListener("keydown", listen)

    expect(heard).toHaveBeenCalledExactlyOnceWith(false)
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull())
  })
})

describe("A menu item that cannot be used now", () => {
  const show = () => {
    const picked = vi.fn<() => void>()
    render(
      <ContextMenu open onOpenChange={() => {}} label="File" anchor={undefined}>
        <ContextMenuItem>Rename</ContextMenuItem>
        <ContextMenuItem unavailable="It has none" onClick={picked}>
          Change icon
        </ContextMenuItem>
      </ContextMenu>,
    )
    return picked
  }

  it("says why under the pointer, and does nothing", async () => {
    const user = userEvent.setup()
    const picked = show()
    const item = await screen.findByRole("menuitem", { name: "Change icon" })
    await user.hover(item)
    const reason = await screen.findByRole("tooltip", undefined, {
      timeout: 2000,
    })
    expect(reason.textContent).toBe("It has none")
    await user.click(item)
    expect(picked).not.toHaveBeenCalled()
  })

  it("is reached with the arrow keys, and says why then", async () => {
    const user = userEvent.setup()
    const picked = show()
    const item = await screen.findByRole("menuitem", { name: "Change icon" })
    screen.getByRole("menuitem", { name: "Rename" }).focus()
    await user.keyboard("{ArrowDown}")
    await waitFor(() => expect(document.activeElement).toBe(item))
    expect((await screen.findByRole("tooltip")).textContent).toBe("It has none")
    expect(item.getAttribute("aria-description")).toBe("It has none")
    await user.keyboard("{Enter}")
    expect(picked).not.toHaveBeenCalled()
  })
})
