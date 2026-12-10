/**
 * The link picker dialog (issue #62): it lists the vault's files — notes and
 * others alike — filtered by what is typed, and the user picks one by
 * clicking it or with the arrow keys and Enter.
 */
import type { TreeNode } from "@rocky/client"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  type LinkFile,
  fallbackLinkText,
  flattenFiles,
  LinkPickerDialog,
} from "./link-picker-dialog.tsx"

afterEach(cleanup)

const FILES: LinkFile[] = [
  { path: "Ideas.typ", name: "Ideas.typ" },
  { path: "Work/Plan.typ", name: "Plan.typ" },
  { path: "photo.png", name: "photo.png" },
]

function openDialog(overrides: Partial<{ files: LinkFile[] }> = {}) {
  const onPick = vi.fn<(path: string) => void>()
  render(
    <LinkPickerDialog
      open
      onOpenChange={vi.fn<(open: boolean) => void>()}
      files={"files" in overrides ? overrides.files : FILES}
      onPick={onPick}
    />,
  )
  return onPick
}

describe("flattenFiles", () => {
  it("lists notes and other files, but not folders", () => {
    const tree: TreeNode = {
      name: "",
      path: "",
      kind: "folder",
      children: [
        { name: "Ideas.typ", path: "Ideas.typ", kind: "note", children: [] },
        { name: "photo.png", path: "photo.png", kind: "file", children: [] },
        {
          name: "Work",
          path: "Work",
          kind: "folder",
          folderNote: "Work/Work.typ",
          children: [
            {
              name: "Plan.typ",
              path: "Work/Plan.typ",
              kind: "note",
              children: [],
            },
          ],
        },
      ],
    }
    expect(flattenFiles(tree)).toEqual([
      { path: "Ideas.typ", name: "Ideas.typ" },
      { path: "photo.png", name: "photo.png" },
      { path: "Work/Work.typ", name: "Work.typ" },
      { path: "Work/Plan.typ", name: "Plan.typ" },
    ])
  })
})

describe("fallbackLinkText", () => {
  it("drops a note's extension and keeps anything else's name", () => {
    expect(fallbackLinkText("Ideas.typ")).toBe("Ideas")
    expect(fallbackLinkText("photo.png")).toBe("photo.png")
  })
})

describe("LinkPickerDialog", () => {
  it("lists the vault's files, notes and others alike", async () => {
    openDialog()
    expect(await screen.findByRole("button", { name: /Ideas/ })).toBeTruthy()
    expect(screen.getByRole("button", { name: /Plan/ })).toBeTruthy()
    // A file the sidebar hides is still linkable (issue #62).
    expect(screen.getByRole("button", { name: /photo/ })).toBeTruthy()
  })

  it("filters the list by what is typed", async () => {
    const user = userEvent.setup()
    openDialog()
    await user.type(screen.getByLabelText("Filter files"), "pl")
    expect(screen.getByRole("button", { name: /Plan/ })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Ideas/ })).toBeNull()
  })

  it("says so when nothing matches", async () => {
    const user = userEvent.setup()
    openDialog()
    await user.type(screen.getByLabelText("Filter files"), "zzz")
    expect(await screen.findByText(/No files match/)).toBeTruthy()
  })

  it("picks the file the user clicks", async () => {
    const user = userEvent.setup()
    const onPick = openDialog()
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    expect(onPick).toHaveBeenCalledWith("Work/Plan.typ")
  })

  it("moves through the matches with the arrow keys and picks with Enter", async () => {
    const user = userEvent.setup()
    const onPick = openDialog()
    const filter = screen.getByLabelText("Filter files")
    await user.click(filter)
    // Down twice, back up once: from Ideas through Plan to photo and back.
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}{Enter}")
    expect(onPick).toHaveBeenCalledWith("Work/Plan.typ")
  })

  it("says it is reading the files while they are not there yet", () => {
    openDialog({ files: undefined })
    expect(screen.getByText("Loading files…")).toBeTruthy()
  })
})
