import type { Engine } from "@rocky/engine"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"
import { layOutWindow } from "./test-drag.ts"
import { openInNewTab } from "./test-tools.ts"
import { memoryVault } from "./test-vault.ts"

// Whole flows through the app take a while on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

beforeAll(() => layOutWindow())
afterEach(cleanup)

const textRect = new DOMRect(0, 0, 10, 20)
Object.defineProperties(Range.prototype, {
  getBoundingClientRect: { configurable: true, value: () => textRect },
  getClientRects: { configurable: true, value: () => [textRect] },
})

const engine: Engine = {
  compile: async () => ({ frames: [], defs: null, diagnostics: [] }),
  highlight: async () => [],
  prose: async () => [],
  complete: async () => null,
  hover: async () => null,
  configure: async () => {},
  invalidate: async () => [],
  dispose() {},
}

type User = ReturnType<typeof userEvent.setup>

const tree = () => within(screen.getByRole("navigation", { name: "Vault" }))
const tab = (name: string) => screen.findByRole("tab", { name })
const focused = () => document.activeElement

/** An app on the desktop with a vault of `files`, all open: the last is current. */
async function start(files: Record<string, string>, names: string[]) {
  const vault = memoryVault(files)
  const asked: string[] = []
  vault.client.openFile = async (path) => void asked.push(`open ${path}`)
  vault.client.showInExplorer = async (path) => void asked.push(`show ${path}`)
  const user = userEvent.setup()
  render(
    <App
      client={vault.client}
      engine={engine}
      platform="desktop"
      pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
    />,
  )
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  for (const name of names) {
    const row = name.replace(/\.(md|excalidraw)$/, "")
    await openInNewTab(user, await tree().findByRole("button", { name: row }))
    await tab(name)
  }
  return { vault, user, asked }
}

async function menuOf(name: string) {
  fireEvent.contextMenu(await tab(name), { clientX: 5, clientY: 5 })
  return screen.findByRole("menu", { name: `${name} tab` })
}
async function choose(user: User, name: string, item: string) {
  await menuOf(name)
  await user.click(await screen.findByRole("menuitem", { name: item }))
}

const hideSidebar = (user: User) => user.keyboard("{Control>}b{/Control}")

/** What a menu has, with `|` for its lines. */
const contentsOf = (menu: HTMLElement) =>
  [
    ...menu.querySelectorAll<HTMLElement>(
      '[role="menuitem"], [role="separator"]',
    ),
  ].map((one) =>
    one.matches('[role="separator"]')
      ? "|"
      : one.querySelector("span")!.textContent,
  )

const newProperty = () =>
  screen.findByRole("combobox", { name: "New property name" })

const two = () => ({
  "Home.typ": 'See #link("Plan")[it]\n',
  "Plan.typ": "The plan\n",
})

describe("the menu of a tab", () => {
  it("has what a note can do, in sections, also when it is not current", async () => {
    await start(two(), ["Home", "Plan"])
    expect(contentsOf(await menuOf("Home"))).toEqual([
      "Close",
      "|",
      "Split right",
      "Split down",
      "|",
      "Rename…",
      "Move file to…",
      "|",
      "Add property",
      "Change icon",
      "|",
      "Copy path",
      "|",
      "Reveal file in Files",
      "Open in default app",
      "Show in system explorer",
      "|",
      "Delete file",
    ])
  })

  it("has only what fits a New tab", async () => {
    await start({}, [])
    expect(contentsOf(await menuOf("New tab"))).toEqual([
      "Split right",
      "Split down",
    ])
  })

  it("says why a picture has no properties", async () => {
    await start({ "Rome.png": "" }, ["Rome.png"])
    await menuOf("Rome.png")
    const item = screen.getByRole("menuitem", { name: "Add property" })
    expect(item.getAttribute("aria-disabled")).toBe("true")
    expect(item.getAttribute("aria-description")).toBe(
      "This type of file has no properties",
    )
  })

  it("has the items of the tree's menu with the same words", async () => {
    await start(two(), ["Home", "Plan"])
    const ofTab = contentsOf(await menuOf("Home"))
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    fireEvent.contextMenu(tree().getByRole("button", { name: "Home" }), {
      clientX: 5,
      clientY: 5,
    })
    const ofTree = contentsOf(await screen.findByRole("menu"))
    for (const item of [
      "Rename…",
      "Move file to…",
      "Change icon",
      "Copy path",
      "Open in default app",
      "Show in system explorer",
      "Delete file",
    ]) {
      expect(ofTab).toContain(item)
      expect(ofTree).toContain(item)
    }
  })
})

describe("renaming from a tab", () => {
  it("is in place in the tree when that shows", async () => {
    const { user, vault } = await start(two(), ["Home", "Plan"])
    await choose(user, "Home", "Rename…")
    const field = await tree().findByRole("textbox", {
      name: "New name for Home",
    })
    await waitFor(() => expect(focused()).toBe(field))
    // The menu that closes does not take the focus back, which ends the name.
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    expect(focused()).toBe(field)
    await user.keyboard("Start{Enter}")
    expect(await tab("Start")).toBeTruthy()
    expect(Object.keys(vault.files)).toContain("Start.typ")
  })

  it("asks in a dialog when it does not, and updates links the same way", async () => {
    const { user, vault } = await start(two(), ["Plan", "Home"])
    await hideSidebar(user)
    await choose(user, "Plan", "Rename…")
    const dialog = await screen.findByRole("dialog", { name: "Rename Plan" })
    const field = within(dialog).getByRole<HTMLInputElement>("textbox", {
      name: "New name for Plan",
    })
    expect(field.value).toBe("Plan")
    await user.clear(field)
    await user.type(field, "Trip{Enter}")
    const links = await screen.findByRole("dialog", { name: "Update links?" })
    await user.click(
      within(links).getByRole("button", { name: "Update links" }),
    )
    expect(await tab("Trip")).toBeTruthy()
    await waitFor(() =>
      expect(vault.files).toEqual({
        "Home.typ": 'See #link("Trip")[it]\n',
        "Trip.typ": "The plan\n",
      }),
    )
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("keeps the dialog, with why, when the name is refused", async () => {
    const { user, vault } = await start(two(), ["Plan"])
    await hideSidebar(user)
    vault.before.rename = () => {
      throw new Error("that name is taken")
    }
    vault.files["Home.typ"] = "Nothing\n"
    await choose(user, "Plan", "Rename…")
    const dialog = await screen.findByRole("dialog", { name: "Rename Plan" })
    await user.keyboard("Home{Enter}")
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "that name is taken",
    )
  })
})

describe("the other items of a tab", () => {
  it("deletes the file of the tab that was clicked", async () => {
    const { user, vault } = await start(two(), ["Home", "Plan"])
    await choose(user, "Home", "Delete file")
    await waitFor(() =>
      expect(vault.files).toEqual({ "Plan.typ": "The plan\n" }),
    )
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Home" })).toBeNull(),
    )
  })

  it("tells when it cannot, with the tree hidden", async () => {
    const { user, vault } = await start(two(), ["Home", "Plan"])
    await hideSidebar(user)
    vault.client.trash = async () => {
      throw new Error("disk full")
    }
    await choose(user, "Home", "Delete file")
    expect(
      await screen.findByText(/Home could not be deleted: .*disk full/, {
        ignore: "nav *",
      }),
    ).toBeTruthy()
    expect(await tab("Home")).toBeTruthy()
  })

  it("asks where to move the file, and then gives the focus back", async () => {
    const { user, vault } = await start(
      { ...two(), "Trips/Rome.typ": "Rome\n" },
      ["Home", "Plan"],
    )
    vault.client.moveRewrites = async () => []
    await choose(user, "Home", "Move file to…")
    expect(
      await screen.findByRole("dialog", { name: "Move Home to…" }),
    ).toBeTruthy()
    await user.keyboard("{Escape}")
    const home = await tab("Home")
    await waitFor(() => expect(focused()).toBe(home))
  })

  it("reveals the file in Files, which it shows", async () => {
    const { user } = await start(two(), ["Home", "Plan"])
    await hideSidebar(user)
    await choose(user, "Home", "Reveal file in Files")
    await waitFor(() =>
      expect(focused()?.closest("[role=treeitem]")?.textContent).toContain(
        "Home",
      ),
    )
  })

  it("hands the file to the system", async () => {
    const { user, asked } = await start(two(), ["Home", "Plan"])
    await choose(user, "Home", "Open in default app")
    await waitFor(() => expect(asked).toEqual(["open Home.typ"]))
    await choose(user, "Home", "Show in system explorer")
    await waitFor(() => expect(asked).toHaveLength(2))
    expect(asked[1]).toBe("show Home.typ")
  })
})

describe("adding a property from a tab", () => {
  it.each([
    { kind: "Typst", path: "Home.typ", name: "Home" },
    { kind: "Markdown", path: "Home.md", name: "Home.md" },
  ])(
    "shows a $kind note and goes to its empty property",
    async ({ path, name }) => {
      const { user, vault } = await start(
        { [path]: "Some text\n", "Plan.typ": "The plan\n" },
        [name, "Plan"],
      )
      await choose(user, name, "Add property")
      await waitFor(async () => expect(focused()).toBe(await newProperty()))
      expect((await tab(name)).getAttribute("aria-selected")).toBe("true")
      await user.keyboard("mood{Tab}good{Enter}")
      await waitFor(() =>
        expect(vault.files[path]).toBe("---\nmood: good\n---\nSome text\n"),
      )
    },
  )

  it.each(["Home.typ", "Home.md"])(
    "leaves the source view of %s",
    async (path) => {
      const name = path.replace(".typ", "")
      const { user } = await start({ [path]: "Some text\n" }, [name])
      await user.click(await screen.findByRole("button", { name: "Source" }))
      await choose(user, name, "Add property")
      await waitFor(async () => expect(focused()).toBe(await newProperty()))
    },
  )

  it("opens the properties of a drawing", async () => {
    const { user } = await start(
      { "Map.excalidraw": '{"type":"excalidraw","elements":[]}', ...two() },
      ["Map.excalidraw", "Plan"],
    )
    await choose(user, "Map.excalidraw", "Add property")
    const panel = await screen.findByRole("dialog", {
      name: "Drawing properties",
    })
    const field = await within(panel).findByRole("combobox", {
      name: "New property name",
    })
    await waitFor(() => expect(focused()).toBe(field))
  })
})

it("does the same to the open file with commands", async () => {
  const { user } = await start(two(), ["Home", "Plan"])
  const command = async (name: string) => {
    await user.keyboard("{Control>}p{/Control}")
    const palette = await screen.findByRole("dialog", {
      name: "Command palette",
    })
    await user.click(within(palette).getByRole("button", { name }))
  }
  await command("Add a property to the open file")
  await waitFor(async () => expect(focused()).toBe(await newProperty()))
  await command("Reveal the open file in Files")
  await waitFor(() =>
    expect(focused()?.closest("[role=treeitem]")?.textContent).toContain(
      "Plan",
    ),
  )
  await user.click(await tab("Plan"))
  await command("Split the tab down")
  await waitFor(() =>
    expect(screen.getAllByRole("tab", { name: "Plan" })).toHaveLength(2),
  )
})
