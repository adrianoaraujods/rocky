import type { Client, Trash } from "@rocky/client"
import { act, cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { TrashView } from "./trash-view.tsx"

afterEach(cleanup)

function setup(paths: string[], restore?: Client["restore"]) {
  let entries: Trash["entries"] = paths.map((path) => ({
    path: `.rocky/trash/${path}`,
    original: path,
    kind: "note",
  }))
  const client = {
    trashed: async () => ({ system: false, entries }),
    restore:
      restore ??
      (async (path: string) => {
        entries = entries.filter((entry) => entry.path !== path)
        return path.slice(".rocky/trash/".length)
      }),
  } as unknown as Client
  const onRestored = vi.fn<(path: string) => void>()
  const { container } = render(
    <TrashView client={client} onRestored={onRestored} />,
  )
  return { user: userEvent.setup(), onRestored, container }
}

describe("TrashView", () => {
  it("shows each file by name with the place it goes back to", async () => {
    setup(["Work/Plan.typ"])
    const row = await screen.findByRole("listitem")
    expect(row.textContent).toBe("Plan.typWork/Plan.typRestore")
  })

  it("restores, says so, and keeps the keyboard in the dialog", async () => {
    const { user, onRestored, container } = setup(["A.typ", "B.typ"])
    await user.click(
      await screen.findByRole("button", { name: "Restore A.typ" }),
    )
    expect(await screen.findByText("Restored A.typ")).toBeTruthy()
    expect(onRestored).toHaveBeenCalledWith("A.typ")
    expect(screen.getAllByRole("listitem")).toHaveLength(1)
    expect(container.contains(document.activeElement)).toBe(true)
  })

  it("keeps a file it could not restore and says why", async () => {
    const { user } = setup(["A.typ"], async () => {
      throw new Error("A.typ already exists")
    })
    await user.click(
      await screen.findByRole("button", { name: "Restore A.typ" }),
    )
    expect((await screen.findByRole("alert")).textContent).toBe(
      "A.typ already exists",
    )
    expect(screen.getAllByRole("listitem")).toHaveLength(1)
  })

  it("restores a second file asked for while the first is on its way", async () => {
    const asked: string[] = []
    let failFirst!: (cause: Error) => void
    const { user, onRestored } = setup(["A.typ", "B.typ"], (path) => {
      asked.push(path)
      return path.endsWith("A.typ")
        ? new Promise((_, reject) => {
            failFirst = reject
          })
        : Promise.resolve("B.typ")
    })
    await user.click(
      await screen.findByRole("button", { name: "Restore A.typ" }),
    )
    await user.click(screen.getByRole("button", { name: "Restore B.typ" }))
    // One at a time: the second waits for the first.
    expect(asked).toEqual([".rocky/trash/A.typ"])

    failFirst(new Error("A.typ already exists"))

    expect(await screen.findByText("Restored B.typ")).toBeTruthy()
    expect(onRestored).toHaveBeenCalledWith("B.typ")
    // The first one's problem is still there to read.
    expect(screen.getByRole("alert").textContent).toBe("A.typ already exists")
  })

  it("keeps its files in place under a press, so the press counts", async () => {
    const asked: string[] = []
    let finishFirst!: () => void
    const { user } = setup(["A.typ", "B.typ"], async (path) => {
      asked.push(path)
      if (path.endsWith("A.typ"))
        await new Promise<void>((resolve) => {
          finishFirst = resolve
        })
      return path.slice(".rocky/trash/".length)
    })
    await user.click(
      await screen.findByRole("button", { name: "Restore A.typ" }),
    )
    const second = screen.getByRole("button", { name: "Restore B.typ" })
    await user.pointer({ keys: "[MouseLeft>]", target: second })
    await act(async () => finishFirst())

    // The line above the list would push the button from under the pointer.
    expect(screen.queryByText("Restored A.typ")).toBeNull()

    await user.pointer({ keys: "[/MouseLeft]", target: second })
    expect(await screen.findByText("Restored B.typ")).toBeTruthy()
    expect(asked).toEqual([".rocky/trash/A.typ", ".rocky/trash/B.typ"])
  })

  it("tells of a problem that came in under a press", async () => {
    let failFirst!: (cause: Error) => void
    const { user } = setup(["A.typ", "B.typ"], (path) =>
      path.endsWith("A.typ")
        ? new Promise((_, reject) => {
            failFirst = reject
          })
        : Promise.resolve("B.typ"),
    )
    await user.click(
      await screen.findByRole("button", { name: "Restore A.typ" }),
    )
    const second = screen.getByRole("button", { name: "Restore B.typ" })
    await user.pointer({ keys: "[MouseLeft>]", target: second })
    await act(async () => failFirst(new Error("A.typ already exists")))
    await user.pointer({ keys: "[/MouseLeft]", target: second })

    expect(await screen.findByText("Restored B.typ")).toBeTruthy()
    expect(screen.getByRole("alert").textContent).toBe("A.typ already exists")
  })
})
