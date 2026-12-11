import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { CommandDialog, type CommandDialogEntry } from "./command-dialog.tsx"

afterEach(cleanup)

const entries = [
  { id: "alpha", label: "Alpha", keywords: ["first"] },
  { id: "beta", label: "Beta", keywords: ["second"], detail: "Runs beta" },
]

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

    expect(onPick).toHaveBeenCalledWith(entries[1])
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
    expect(onPick).toHaveBeenCalledWith(entries[1])

    await user.type(screen.getByLabelText("Filter commands"), "missing")
    expect(screen.getByText("No commands match")).toBeTruthy()
  })
})
