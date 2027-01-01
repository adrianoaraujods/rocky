import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { CommandDialog, type CommandDialogEntry } from "./command-dialog.tsx"

afterEach(cleanup)

const entries = [
  { id: "alpha", label: "Alpha", keywords: ["first"] },
  { id: "beta", label: "Beta", keywords: ["second"], detail: "Runs beta" },
]

/** Renders the dialog and gives the label of the highlighted entry. */
function open(list: CommandDialogEntry[], loading?: boolean) {
  const onPick = vi.fn<(entry: CommandDialogEntry) => void>()
  const dialog = (shown: CommandDialogEntry[], busy?: boolean) => (
    <CommandDialog
      open
      title="Commands"
      inputLabel="Filter commands"
      entries={shown}
      loading={busy}
      emptyMessage="No commands match"
      emptyHint="Try another word."
      onOpenChange={vi.fn<(open: boolean) => void>()}
      onPick={onPick}
    />
  )
  const { rerender } = render(dialog(list, loading))
  const filter = screen.getByLabelText("Filter commands")
  return {
    user: userEvent.setup(),
    onPick,
    filter,
    update: (shown: CommandDialogEntry[]) => rerender(dialog(shown, false)),
    active: () =>
      document.getElementById(
        filter.getAttribute("aria-activedescendant") ?? "",
      )?.textContent,
  }
}

const rows = () => screen.getAllByRole("listitem").map((row) => row.textContent)

describe("CommandDialog", () => {
  it("filters by labels and keywords, then picks with the keyboard", async () => {
    const user = userEvent.setup()
    const onPick = vi.fn<(entry: CommandDialogEntry) => void>()
    render(
      <CommandDialog
        open
        title="Commands"
        inputLabel="Filter commands"
        entries={entries}
        emptyMessage="No commands match"
        onOpenChange={vi.fn<(open: boolean) => void>()}
        onPick={onPick}
      />,
    )

    await user.type(screen.getByLabelText("Filter commands"), "second")
    expect(screen.queryByRole("button", { name: /Alpha/ })).toBeNull()
    expect(screen.getByRole("button", { name: /Beta/ })).toBeTruthy()
    await user.keyboard("{Enter}")

    expect(onPick).toHaveBeenCalledWith(entries[1], false)
  })

  it("moves through entries with arrows and reports an empty result", async () => {
    const user = userEvent.setup()
    const onPick = vi.fn<(entry: CommandDialogEntry) => void>()
    render(
      <CommandDialog
        open
        title="Commands"
        inputLabel="Filter commands"
        entries={entries}
        emptyMessage="No commands match"
        onOpenChange={vi.fn<(open: boolean) => void>()}
        onPick={onPick}
      />,
    )

    await user.click(screen.getByLabelText("Filter commands"))
    await user.keyboard("{ArrowDown}{Enter}")
    expect(onPick).toHaveBeenCalledWith(entries[1], false)

    await user.type(screen.getByLabelText("Filter commands"), "missing")
    expect(screen.getByText("No commands match")).toBeTruthy()
  })

  it("is ready to type in as soon as it opens", async () => {
    const { user, filter } = open(entries)
    await waitFor(() => expect(document.activeElement).toBe(filter))
    await user.keyboard("bet")
    expect((filter as HTMLInputElement).value).toBe("bet")
  })

  it("has the keyboard before the next frame", async () => {
    const frames = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation(() => 0)
    const { filter } = open(entries)
    await Promise.resolve()
    expect(document.activeElement).toBe(filter)
    frames.mockRestore()
  })

  describe("with nothing to pick yet", () => {
    it("picks the match for what is typed once it comes, and once only", async () => {
      const { user, filter, onPick, update } = open([], true)
      await user.type(filter, "bet{Enter}{Enter}")
      expect(onPick).not.toHaveBeenCalled()
      update(entries)
      expect(onPick).toHaveBeenCalledExactlyOnceWith(entries[1], false)
      update([...entries])
      expect(onPick).toHaveBeenCalledTimes(1)
    })

    it.each([
      ["{ArrowDown}{Enter}", 1],
      ["{ArrowUp}{Enter}", 2],
      ["{ArrowDown}{ArrowDown}{ArrowUp}{Enter}", 1],
      ["{PageDown}{Enter}", 2],
      ["{Enter}{ArrowDown}{Enter}", 1],
      ["{ArrowDown}a{Enter}", 0],
    ])("picks what %s leads to once it comes", async (keys, index) => {
      const three = [...entries, { id: "gamma", label: "Gamma" }]
      const { user, onPick, update } = open([], true)
      await user.keyboard(keys)
      update(three)
      expect(onPick).toHaveBeenCalledExactlyOnceWith(three[index], false)
    })

    it("highlights what an arrow leads to once it comes", async () => {
      const { user, active, onPick, update } = open([], true)
      await user.keyboard("{ArrowDown}")
      update(entries)
      expect(active()).toContain("Beta")
      expect(onPick).not.toHaveBeenCalled()
      await user.keyboard("{ArrowDown}")
      expect(active()).toContain("Alpha")
    })

    it("keeps to a new tab when that was asked for", async () => {
      const { user, onPick, update } = open([], true)
      await user.keyboard("{Control>}{Enter}{/Control}")
      update(entries)
      expect(onPick).toHaveBeenCalledExactlyOnceWith(entries[0], true)
    })

    it.each(["a", "{Backspace}", "{ArrowDown}"])(
      "forgets Enter when %s follows",
      async (key) => {
        const { user, filter, onPick, update } = open([], true)
        await user.type(filter, `bet{Enter}${key}`)
        update(entries)
        expect(onPick).not.toHaveBeenCalled()
      },
    )

    it("does not take an Enter that is held down since before", () => {
      const { filter, onPick, update } = open([], true)
      fireEvent.keyDown(filter, { key: "Enter", repeat: true })
      update(entries)
      expect(onPick).not.toHaveBeenCalled()
    })

    it("forgets Enter when nothing matches in the end", async () => {
      const { user, filter, onPick, update } = open([], true)
      await user.type(filter, "zzz{Enter}")
      update(entries)
      update([...entries, { id: "z", label: "zzz" }])
      expect(onPick).not.toHaveBeenCalled()
    })
  })

  it("highlights the best match, whatever the order given", async () => {
    const { user, filter, onPick, active } = open([
      { id: "a", label: "Explanation" },
      { id: "b", label: "Work plan" },
      { id: "c", label: "Plan" },
    ])
    expect(active()).toBe("Explanation")
    await user.type(filter, "plan")
    expect(active()).toBe("Plan")
    await user.keyboard("{Enter}")
    expect(onPick.mock.lastCall?.[0].id).toBe("c")
  })

  it("marks what matched, and shows a keyword that is not on the entry", async () => {
    const { user, filter } = open([
      { id: "a", label: "New note", keywords: ["create"] },
      { id: "b", label: "Create folder" },
    ])
    await user.type(filter, "crea")
    expect(
      screen.getAllByText("Crea", { selector: "mark" }).map((m) => m.tagName),
    ).toEqual(["MARK"])
    expect(screen.getByRole("button", { name: "New note create" })).toBeTruthy()
  })

  it("wraps around the ends and skips disabled entries", async () => {
    const { user, filter, active } = open([
      { id: "a", label: "One" },
      { id: "b", label: "Two", disabled: true },
      { id: "c", label: "Three" },
    ])
    await user.click(filter)
    await user.keyboard("{ArrowDown}")
    expect(active()).toBe("Three")
    await user.keyboard("{ArrowDown}")
    expect(active()).toBe("One")
    await user.keyboard("{ArrowUp}")
    expect(active()).toBe("Three")
  })

  it("keeps the highlight on its entry when more entries arrive", async () => {
    const { user, filter, active, update } = open(entries, true)
    await user.click(filter)
    await user.keyboard("{ArrowDown}")
    update([{ id: "new", label: "Aardvark" }, ...entries])
    expect(active()).toContain("Beta")
  })

  it("keeps the best match highlighted, in its place, when better ones arrive", async () => {
    const plans = [
      { id: "a", label: "Another plan" },
      { id: "b", label: "Old plan" },
    ]
    const { user, filter, active, update, onPick } = open(plans, true)
    await user.type(filter, "plan")
    expect(active()).toBe("Another plan")

    // More than are drawn, all of them better.
    update([
      ...Array.from({ length: 300 }, (_, i) => ({
        id: `new ${i}`,
        label: "Plan",
      })),
      ...plans,
    ])
    expect(active()).toBe("Another plan")
    expect(rows().slice(0, 3)).toEqual(["Another plan", "Plan", "Plan"])
    await user.keyboard("{Enter}")
    expect(onPick.mock.lastCall?.[0].id).toBe("a")

    // Moving on leaves the rows where they are.
    await user.keyboard("{ArrowDown}")
    expect(active()).toBe("Plan")
    expect(rows()[0]).toBe("Another plan")

    // What is typed next ranks them afresh.
    await user.type(filter, " ")
    expect(rows()[0]).toBe("Plan")
    expect(active()).toBe("Plan")
  })

  it("says it is loading, not that nothing matches, until all is there", async () => {
    const { user, filter, update } = open(entries, true)
    await user.type(filter, "zzz")
    expect(screen.getByText("Loading…")).toBeTruthy()
    expect(screen.queryByText("No commands match")).toBeNull()
    update(entries)
    expect(
      screen.getByText("No commands match").parentElement?.textContent,
    ).toBe("No commands match “zzz”")
    expect(screen.getByText("Try another word.")).toBeTruthy()
  })

  it("draws a long list in part and says so", () => {
    open(
      Array.from({ length: 1000 }, (_, i) => ({ id: `${i}`, label: `N ${i}` })),
    )
    expect(screen.getAllByRole("listitem")).toHaveLength(200)
    expect(screen.getByText(/first 200 of 1000/)).toBeTruthy()
  })
})
