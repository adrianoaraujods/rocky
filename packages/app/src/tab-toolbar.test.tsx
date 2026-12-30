import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { ShowInTreeContext, ToolbarLocation } from "./tab-toolbar.tsx"

afterEach(cleanup)

describe("the location in a tab's toolbar", () => {
  it("has a button for each folder and for the file", async () => {
    const shown: string[] = []
    const user = userEvent.setup()
    render(
      <ShowInTreeContext value={(path) => void shown.push(path)}>
        <ToolbarLocation
          file={{ path: "Work/Clients/Acme.typ", name: "Acme" }}
        />
      </ShowInTreeContext>,
    )

    const buttons = screen.getAllByRole("button")
    expect(buttons.map(({ textContent }) => textContent)).toEqual([
      "Work",
      "Clients",
      "Acme.typ",
    ])
    for (const button of buttons) await user.click(button)
    expect(shown).toEqual(["Work", "Work/Clients", "Work/Clients/Acme.typ"])

    await user.tab({ shift: true })
    await user.keyboard("{Enter}")
    expect(shown.at(-1)).toBe("Work/Clients")
  })

  it("has none for a file from outside the vault", () => {
    render(
      <ShowInTreeContext value={() => {}}>
        <ToolbarLocation
          file={{ path: "outside:1", name: "Notes.typ", outside: true }}
        />
      </ShowInTreeContext>,
    )

    expect(screen.getByText("Notes.typ")).toBeTruthy()
    expect(screen.queryByRole("button")).toBeNull()
  })
})
