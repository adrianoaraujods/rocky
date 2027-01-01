import type {
  FolderChanges,
  FolderDetails,
  FolderItem,
  TreeNode,
} from "@rocky/client"
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ComponentProps } from "react"
import { afterEach, describe, expect, it } from "vitest"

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

async function show(
  details: Partial<FolderDetails>,
  folder = "Work",
  more: Partial<ComponentProps<typeof FolderSettingsDialog>> = {},
) {
  const changes: FolderChanges[] = []
  const state = { closed: 0, failure: undefined as string | undefined }
  render(
    <FolderSettingsDialog
      client={{
        folderSettings: async () => ({
          settings: { templates: {} },
          inherited: {},
          items: [],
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
      {...more}
    />,
  )
  await screen.findByRole("tab", { name: "Items" })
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

const names = () =>
  screen
    .getAllByRole("button", { name: /^Move / })
    .map((handle) => handle.getAttribute("aria-label")?.slice(5))
const handle = (name: string) =>
  screen.getByRole("button", { name: `Move ${name}` })
/** Picks `action` in the menu of the item `name`. */
async function pick(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  action: string,
) {
  await user.click(screen.getByRole("button", { name: `Options for ${name}` }))
  await user.click(await screen.findByText(action))
}

describe("the items", () => {
  const files = ["Deep", "Ideas.typ", "Plan.typ", ".secret"]
  const work = node("Work", "folder", [
    node("Work/Deep", "folder"),
    node("Work/Ideas.typ"),
    node("Work/Plan.typ"),
    node("Work/.secret", "file"),
  ])
  const paths = files.map((path) => ({ path }))
  const seen = paths.slice(0, 3)

  const showItems = async (items: FolderItem[] = paths) => {
    const shown = await show({ items }, "Work", {
      tree: node("", "folder", [work]),
      startsAt: "items",
      visible: ({ name }) => !name.startsWith("."),
      client: {
        folderSettings: async () => ({
          settings: { templates: {} },
          inherited: {},
          items,
        }),
        listNotes: async () => [
          { path: "Work/Ideas.typ", title: "All ideas", aliases: ["Thoughts"] },
        ],
      },
    })
    await screen.findByRole("list", { name: "Items" })
    return shown
  }
  it("are moved with the keyboard, and written once confirmed", async () => {
    const { user, changes } = await showItems()
    expect(names()).toEqual(["Deep", "Ideas", "Plan"])
    handle("Deep").focus()
    await user.keyboard("{ArrowDown}{ArrowDown}")
    expect(document.activeElement).toBe(handle("Plan"))
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}")
    expect(names()).toEqual(["Deep", "Plan", "Ideas"])
    expect(document.activeElement).toBe(handle("Plan"))
    expect(screen.getByRole("status").textContent).toBe("Plan: 2 of 3")
    await user.keyboard("{Alt>}{Home}{/Alt}")
    expect(names()).toEqual(["Plan", "Deep", "Ideas"])
    expect(changes).toEqual([])
    await user.click(confirm())
    // The hidden file is left out of both.
    expect(changes).toEqual([
      {
        items: {
          from: seen,
          to: [{ path: "Plan.typ" }, { path: "Deep" }, { path: "Ideas.typ" }],
        },
      },
    ])
  })

  it("get separators and links after the row the keys were on", async () => {
    const { user, changes } = await showItems()
    handle("Deep").focus()
    await user.click(screen.getByRole("button", { name: "Add separator" }))
    await user.type(
      await screen.findByLabelText("Label (optional)"),
      "Rest{Enter}",
    )
    await waitFor(() => expect(document.activeElement).toBe(handle("Rest")))
    await user.click(screen.getByRole("button", { name: "Add link" }))
    await user.type(
      await screen.findByLabelText("Address"),
      "javascript:x{Enter}",
    )
    expect((await screen.findByRole("alert")).textContent).toContain("https://")
    await user.clear(screen.getByLabelText("Address"))
    await user.type(screen.getByLabelText("Address"), "example.com{Enter}")
    expect(names()).toEqual(["Deep", "Rest", "example.com", "Ideas", "Plan"])
    await pick(user, "Rest", "Edit…")
    await user.clear(await screen.findByLabelText("Label (optional)"))
    await user.click(screen.getByRole("button", { name: "Done" }))
    await pick(user, "example.com", "Remove")
    expect(changes).toEqual([])
    await user.click(confirm())
    expect(changes[0]?.items?.to).toEqual([
      { path: "Deep" },
      { separator: "" },
      { path: "Ideas.typ" },
      { path: "Plan.typ" },
    ])
  })

  it("show a note as one of its names, and a folder as its contents", async () => {
    const { user, changes } = await showItems([
      { path: "Deep" },
      { path: "Ideas.typ", showAs: "Gone" },
    ])
    // It has no such name any more.
    await waitFor(() => expect(names()).toEqual(["Deep", "Ideas"]))
    await pick(user, "Ideas", "Show as Thoughts")
    await waitFor(() => expect(names()).toEqual(["Deep", "Thoughts"]))
    await pick(user, "Deep", "Show its contents here")
    await user.click(confirm())
    expect(changes[0]?.items?.to).toEqual([
      { path: "Deep", inline: true },
      { path: "Ideas.typ", showAs: "Thoughts" },
    ])
  })

  it("are sorted by name once the user knows what goes with that", async () => {
    const items = [{ path: "Plan.typ" }, { separator: "S" }, { path: "Deep" }]
    const { user, changes } = await showItems(items)
    await user.click(screen.getByRole("button", { name: "Sort by name" }))
    const asked = await screen.findByRole("dialog", { name: "Sort by name?" })
    expect(asked.textContent).toContain("1 separator")
    await user.click(
      within(asked).getByRole("button", { name: "Sort by name" }),
    )
    await waitFor(() => expect(names()).toEqual(["Deep", "Plan"]))
    await user.click(confirm())
    expect(changes).toEqual([{ items: { from: items, to: null } }])
  })

  it("sort with the clones, which stay, as nothing else has them", async () => {
    const items = [
      { path: "Plan.typ" },
      { separator: "S" },
      { path: "/Far/Ideas too.typ", showAs: "Mine" },
      { path: "Deep" },
    ]
    const { user, changes } = await showItems(items)
    expect(names()).toEqual(["Plan", "S", "Ideas too.typ", "Deep"])
    screen.getByText("Nothing is at Far/Ideas too.typ any more")
    await user.click(screen.getByRole("button", { name: "Sort by name" }))
    const asked = await screen.findByRole("dialog", { name: "Sort by name?" })
    expect(asked.textContent).not.toContain("name chosen")
    await user.click(
      within(asked).getByRole("button", { name: "Sort by name" }),
    )
    await waitFor(() =>
      expect(names()).toEqual(["Deep", "Ideas too.typ", "Plan"]),
    )
    await user.click(confirm())
    expect(changes).toEqual([
      { items: { from: items, to: [items[3], items[2], items[0]] } },
    ])
  })

  it("are drawn only where they can be seen in a large folder", async () => {
    await showItems(
      Array.from({ length: 5000 }, (_, at) => ({ path: `Note ${at}.typ` })),
    )
    expect(names().length).toBeLessThan(200)
  })
})
