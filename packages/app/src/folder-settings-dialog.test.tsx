import type { FolderChanges, FolderDetails, TreeNode } from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it } from "vitest"

import { FolderSettingsDialog } from "./folder-settings-dialog.tsx"
import { newFileTypes } from "./new-files.ts"

afterEach(cleanup)

const node = (
  path: string,
  kind: TreeNode["kind"] = "note",
  children: TreeNode[] = [],
): TreeNode => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind,
  children,
})

const tree = node("", "folder", [
  node("Templates", "folder", [
    node("Templates/Meeting.typ"),
    node("Templates/List.md"),
  ]),
  {
    ...node("Work", "folder", [node("Work/Overview.typ")]),
    folderNote: "Work/Work.typ",
  },
])

async function show(details: Partial<FolderDetails>, folder = "Work") {
  const changes: FolderChanges[] = []
  const state = { closed: 0, failure: undefined as string | undefined }
  render(
    <FolderSettingsDialog
      client={{
        folderSettings: async () => ({
          settings: { templates: {} },
          inherited: {},
          ...details,
        }),
        listNotes: async () => [
          { path: "Work/Work.typ", title: "Business", aliases: ["Job"] },
          { path: "Work/Overview.typ", title: "All of it", aliases: [] },
        ],
      }}
      tree={tree}
      folder={folder}
      types={newFileTypes([], undefined)}
      templatesFolder="Templates"
      onClose={() => state.closed++}
      onChange={async (change) => {
        if (state.failure) throw new Error(state.failure)
        changes.push(change)
      }}
    />,
  )
  await screen.findByLabelText("Typst note")
  return { changes, state, user: userEvent.setup() }
}

const confirm = () => screen.getByRole("button", { name: "Confirm" })
const field = (name: string) => screen.getByLabelText<HTMLSelectElement>(name)
const options = (name: string) =>
  [...field(name).options].map((option) => option.textContent)

it("sends only what was changed, and nothing before it is confirmed", async () => {
  const { user, changes, state } = await show({
    settings: { title: "Mine", icon: "map", open: true, templates: {} },
  })
  await user.clear(field("Title"))
  await user.selectOptions(field("Folder note"), "Overview.typ")
  await user.selectOptions(field("Typst note"), "Meeting")
  await user.click(field("Open by default in the file tree"))
  expect(changes).toEqual([])
  await user.click(confirm())
  expect(changes).toEqual([
    {
      title: null,
      index: "Overview.typ",
      open: null,
      templates: { typst: "/Templates/Meeting.typ" },
    },
  ])
  expect(state.closed).toBe(1)
})

it("writes nothing when nothing changed", async () => {
  const { user, changes, state } = await show({})
  await user.click(confirm())
  expect(changes).toEqual([])
  expect(state.closed).toBe(1)
})

it("offers the names of the folder note as the title", async () => {
  const { user, changes } = await show({})
  await user.click(field("Title"))
  expect(
    (await screen.findAllByRole("option"))
      .map((option) => option.textContent)
      .filter((name) => name === "Business" || name === "Job"),
  ).toEqual(["Business", "Job"])
  await user.click(screen.getByRole("option", { name: "Job" }))
  await user.click(confirm())
  await waitFor(() => expect(changes).toEqual([{ title: "Job" }]))
})

it("says what a folder around it has new notes start from", async () => {
  await show({
    inherited: { typst: { template: "/Templates/Meeting.typ", folder: "" } },
  })
  expect(options("Typst note")).toEqual([
    "As in the vault: Meeting",
    "None",
    "Meeting",
  ])
})

it("says which template and folder note are missing, and keeps them", async () => {
  const { user, changes } = await show({
    settings: { index: "Gone.typ", templates: { typst: "/Templates/Old.typ" } },
  })
  expect(
    screen.getByText(/Gone\.typ is not a note in this folder/),
  ).toBeTruthy()
  expect(
    screen.getByText(
      /The template \/Templates\/Old\.typ is not there any more/,
    ),
  ).toBeTruthy()
  await user.click(field("Open by default in the file tree"))
  await user.click(confirm())
  expect(changes).toEqual([{ open: true }])
})

it("changes nothing in a file that is not valid JSON, and says so", async () => {
  await show({ problem: "expected `,` at line 2" })
  expect(screen.getByRole("alert").textContent).toContain(
    "Work/.rocky.json is not valid JSON",
  )
  expect(field("Title").matches(":disabled")).toBe(true)
  expect(confirm().matches(":disabled")).toBe(true)
})

it("stays with what was typed when it cannot be saved", async () => {
  const { user, state } = await show({})
  state.failure = "no disk"
  await user.type(field("Title"), "Mine")
  await user.click(confirm())
  expect((await screen.findByRole("alert")).textContent).toContain("no disk")
  expect(field("Title").value).toBe("Mine")
  expect(state.closed).toBe(0)
})

it("has only templates for the vault itself", async () => {
  await show({}, "")
  expect(screen.queryByLabelText("Title")).toBeNull()
  expect(screen.queryByLabelText("Folder note")).toBeNull()
})
