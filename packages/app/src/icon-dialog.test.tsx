// The dialog that asks for an icon, and the icons it offers.

import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { IconDialog } from "./icon-dialog.tsx"
import * as icons from "./lucide-icons.ts"
import keywords from "./lucide-keywords.json"
import { findIcon, iconNames } from "./lucide-set.ts"

vi.mock(import("./lucide-icons.ts"), { spy: true })

afterEach(cleanup)

/** The dialog as it opens, with its icons still to come. */
function open(value?: string) {
  const onPick = vi.fn<(value: string) => void>()
  const onClose = vi.fn<() => void>()
  render(
    <IconDialog
      title="Change icon"
      value={value}
      onClose={onClose}
      onPick={onPick}
    />,
  )
  return { user: userEvent.setup(), onPick, onClose }
}

async function show(value?: string) {
  const opened = open(value)
  const grid = await screen.findByRole("listbox", { name: "Icons" })
  return { ...opened, grid }
}

const selected = () =>
  screen
    .queryAllByRole("option", { selected: true })
    .map((option) => option.getAttribute("aria-label"))
const active = (grid: HTMLElement) =>
  document
    .getElementById(grid.getAttribute("aria-activedescendant") ?? "")
    ?.getAttribute("aria-label")
const search = () => screen.getByRole("searchbox", { name: "Search icons" })
const confirm = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Confirm" })
const option = (name: string) => screen.findByRole("option", { name })

it("has Lucide's keywords for the very icons of this version", () => {
  const names = Object.keys(keywords).map((name) => findIcon(name)?.name)
  expect(names.toSorted()).toEqual([...iconNames])
})

describe("Choosing an icon", () => {
  it("offers all icons, but draws only some of them", async () => {
    const { grid } = await show()
    const drawn = within(grid).getAllByRole("option")
    expect(drawn[0].getAttribute("aria-setsize")).toBe(`${iconNames.length}`)
    expect(drawn.length).toBeLessThan(100)
    expect(drawn[0].textContent).toBe(iconNames[0])
  })

  it("can be confirmed once one is selected, not before", async () => {
    const { user, onPick, onClose } = await show()
    expect(confirm().disabled).toBe(true)
    await user.type(search(), "book-open")
    await user.click(await option("book-open"))
    expect(selected()).toEqual(["book-open"])
    expect(onPick).not.toHaveBeenCalled()
    await user.click(confirm())
    expect(onPick).toHaveBeenCalledExactlyOnceWith("book-open")
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each(["book-open", "BookOpen", "lucide:book-open"])(
    "starts at the icon there is, written %s, and leaves that as it is",
    async (value) => {
      const { user, grid, onPick, onClose } = await show(value)
      await user.click(search())
      await waitFor(() => expect(active(grid)).toBe("book-open"))
      expect(selected()).toEqual(["book-open"])
      await user.click(confirm())
      expect(onClose).toHaveBeenCalledOnce()
      expect(onPick).not.toHaveBeenCalled()
    },
  )

  it("has nothing selected for a text, which no icon is", async () => {
    await show("📚")
    expect(selected()).toEqual([])
    expect(confirm().disabled).toBe(true)
  })

  it("finds icons by Lucide's keywords, names first", async () => {
    const { user, grid } = await show()
    // `activity` has it as a keyword only.
    await user.type(search(), "seismic")
    expect(await option("activity")).toBeTruthy()
    await user.clear(search())
    await user.type(search(), "book open")
    await waitFor(() => expect(active(grid)).toBe("book-open"))
    await user.clear(search())
    await user.type(search(), "no such icon")
    expect(await screen.findByText(/No icons match/)).toBeTruthy()
  })

  it("works with the arrow keys and Enter", async () => {
    const { user, grid, onPick } = await show()
    await user.click(search())
    await user.keyboard("{ArrowDown}")
    expect(document.activeElement).toBe(grid)
    expect(active(grid)).toBe(iconNames[0])
    // Two in a row, where there is no layout.
    await user.keyboard("{ArrowRight}{ArrowDown}{ArrowLeft}")
    expect(active(grid)).toBe(iconNames[2])
    expect(selected()).toEqual([])
    await user.keyboard("{Enter}")
    expect(selected()).toEqual([iconNames[2]])
    expect(onPick).not.toHaveBeenCalled()
    await user.keyboard("{Enter}")
    expect(onPick).toHaveBeenCalledExactlyOnceWith(iconNames[2])
  })

  it("goes from the first row back to the search", async () => {
    const { user } = await show()
    await user.click(search())
    await user.keyboard("{ArrowDown}{ArrowUp}")
    expect(document.activeElement).toBe(search())
  })

  it("takes the best match with Enter in the search", async () => {
    const { user, onPick } = await show("map")
    await user.type(search(), "x{Enter}")
    expect(selected()).toEqual(["x"])
    await user.keyboard("{Enter}")
    // `x` alone would be the letter.
    expect(onPick).toHaveBeenCalledExactlyOnceWith("lucide:x")
  })

  it("keeps the Enters pressed before the icons are there", async () => {
    const arrival = new EventTarget()
    const load = icons.loadIconChoices
    vi.spyOn(icons, "loadIconChoices").mockImplementationOnce(async () => {
      await new Promise((resolve) => arrival.addEventListener("load", resolve))
      return load()
    })
    const { user, onPick } = open()
    await user.type(search(), "anchor{Enter}{Enter}")
    expect(screen.queryByRole("listbox")).toBeNull()
    expect(onPick).not.toHaveBeenCalled()
    arrival.dispatchEvent(new Event("load"))
    await waitFor(() =>
      expect(onPick).toHaveBeenCalledExactlyOnceWith("anchor"),
    )
  })

  it("changes nothing on Cancel and Escape", async () => {
    const { user, onPick, onClose } = await show("map")
    await user.type(search(), "house{Enter}")
    await user.click(screen.getByRole("button", { name: "Cancel" }))
    await user.keyboard("{Escape}")
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(onPick).not.toHaveBeenCalled()
  })
})
