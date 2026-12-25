/**
 * The link picker dialog (issue #62): it lists the vault's files — notes and
 * others alike — filtered by what is typed, and the user picks one by
 * clicking it or with the arrow keys and Enter. When the picked file is a
 * note with headings, a heading step follows (issue #63): the user picks
 * the heading to link to, and `onPick` carries it.
 */
import type { Heading, TreeNode } from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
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

const HEADINGS: Heading[] = [
  { text: "Intro", offset: 0, label: "intro" },
  { text: "Details", offset: 10, label: null },
]

/** Headings that are read only once the test says so. */
function pendingHeadings() {
  const pending = {} as { resolve: (headings: Heading[]) => void }
  const promise = new Promise<Heading[]>((resolve) => {
    pending.resolve = resolve
  })
  return Object.assign(pending, { promise })
}

function openDialog(
  overrides: Partial<{
    files: LinkFile[]
    loadHeadings: (path: string) => Promise<Heading[]>
  }> = {},
) {
  const onPick = vi.fn<(path: string, heading?: Heading) => void>()
  render(
    <LinkPickerDialog
      open
      onOpenChange={vi.fn<(open: boolean) => void>()}
      files={"files" in overrides ? overrides.files : FILES}
      loadHeadings={
        "loadHeadings" in overrides ? overrides.loadHeadings : undefined
      }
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

  it("asks for a heading when the picked file has one", async () => {
    const user = userEvent.setup()
    const onPick = openDialog({ loadHeadings: async () => HEADINGS })
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    // The heading step lists the note's headings, not the files (issue #63).
    expect(await screen.findByRole("button", { name: /Intro/ })).toBeTruthy()
    expect(screen.getByRole("button", { name: /Details/ })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /photo/ })).toBeNull()
    // Nothing was picked yet: only the heading choice links.
    expect(onPick).not.toHaveBeenCalled()
  })

  it("picks the heading the user clicks, with the file it lives in", async () => {
    const user = userEvent.setup()
    const onPick = openDialog({ loadHeadings: async () => HEADINGS })
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    await user.click(await screen.findByRole("button", { name: /Details/ }))
    expect(onPick).toHaveBeenCalledWith("Work/Plan.typ", {
      text: "Details",
      offset: 10,
      label: null,
    })
  })

  it("moves through the headings with the arrow keys and picks with Enter", async () => {
    const user = userEvent.setup()
    const onPick = openDialog({ loadHeadings: async () => HEADINGS })
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    await screen.findByRole("button", { name: /Intro/ })
    // Down twice: past the whole note, onto Intro, then Details; Enter
    // picks Details.
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}")
    expect(onPick).toHaveBeenCalledWith("Work/Plan.typ", {
      text: "Details",
      offset: 10,
      label: null,
    })
  })

  it("links to the whole note when the first heading entry is picked", async () => {
    const user = userEvent.setup()
    const onPick = openDialog({ loadHeadings: async () => HEADINGS })
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    await screen.findByRole("button", { name: /Intro/ })
    // The first entry is the whole note: Enter links to the note itself.
    await user.keyboard("{Enter}")
    expect(onPick).toHaveBeenCalledWith("Work/Plan.typ")
  })

  it("filters the headings by what is typed", async () => {
    const user = userEvent.setup()
    openDialog({ loadHeadings: async () => HEADINGS })
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    await screen.findByRole("button", { name: /Intro/ })
    await user.type(screen.getByLabelText("Filter headings"), "det")
    expect(screen.getByRole("button", { name: /Details/ })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Intro/ })).toBeNull()
  })

  it("goes back to the files", async () => {
    const user = userEvent.setup()
    openDialog({ loadHeadings: async () => HEADINGS })
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    await screen.findByRole("button", { name: /Intro/ })
    await user.click(screen.getByRole("button", { name: "Back to files" }))
    expect(await screen.findByRole("button", { name: /photo/ })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Intro/ })).toBeNull()
  })

  it("links straight to a file whose headings could not be read", async () => {
    const user = userEvent.setup()
    const onPick = openDialog({
      loadHeadings: () => Promise.reject(new Error("unreachable")),
    })
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    // The link still works, just without a heading (issue #63).
    expect(onPick).toHaveBeenCalledWith("Work/Plan.typ")
  })

  it("picks the best matching heading over the whole note", async () => {
    const user = userEvent.setup()
    const onPick = openDialog({ loadHeadings: async () => HEADINGS })
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    await user.type(await screen.findByLabelText("Filter headings"), "det")
    // The whole note stays within reach, after the matches.
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["Details", "Whole note"])
    await user.keyboard("{Enter}")
    expect(onPick).toHaveBeenCalledWith("Work/Plan.typ", HEADINGS[1])
  })

  it("keeps the keyboard in the filter from step to step", async () => {
    const user = userEvent.setup()
    openDialog({ loadHeadings: async () => HEADINGS })
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    const headings = await screen.findByLabelText("Filter headings")
    expect(document.activeElement).toBe(headings)
    await user.click(screen.getByRole("button", { name: "Back to files" }))
    expect(document.activeElement).toBe(screen.getByLabelText("Filter files"))
  })

  it("links once, however often Enter is pressed while headings are read", async () => {
    const user = userEvent.setup()
    const headings = pendingHeadings()
    const onPick = openDialog({ loadHeadings: () => headings.promise })
    await user.click(screen.getByLabelText("Filter files"))
    await user.keyboard("{Enter}{Enter}")
    headings.resolve([])
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1))
  })

  it("does not link when the dialog closed before the headings were read", async () => {
    const user = userEvent.setup()
    const headings = pendingHeadings()
    const onPick = openDialog({ loadHeadings: () => headings.promise })
    await user.click(await screen.findByRole("button", { name: /Plan/ }))
    cleanup()
    headings.resolve([])
    await headings.promise
    expect(onPick).not.toHaveBeenCalled()
  })
})
