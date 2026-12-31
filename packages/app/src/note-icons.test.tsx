// The icon a note has from its `icon` property, wherever notes are shown.

import type { Client, TreeNode } from "@rocky/client"
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it } from "vitest"

import { App } from "./index.ts"
import { PropertiesPanel } from "./properties-panel.tsx"

afterEach(cleanup)

/** A vault whose notes have `icons`, which `change` replaces from outside. */
function vaultWith(icons: Record<string, string | undefined>) {
  let told: Parameters<NonNullable<Client["watchVault"]>>[0][] = []
  const paths = Object.keys(icons)
  const known = {
    openVault: async () => {},
    async tree(): Promise<TreeNode> {
      const children = paths.map(
        (path): TreeNode => ({
          name: path,
          path,
          kind: "note",
          icon: icons[path],
          children: [],
        }),
      )
      return { name: "", path: "", kind: "folder", children }
    },
    readNote: async () => "= Note\n",
    listProperties: async () => [],
    propertyTypes: async () => [],
    setPropertyType: async () => {},
    setPropertyHidden: async () => {},
    readDictionary: async () => [],
    addWord: async () => {},
    removeWord: async () => {},
    newNoteTemplate: async () => null,
    folderSettings: async () => ({
      settings: { templates: {} },
      inherited: {},
      items: [],
    }),
    changeFolderSettings: async () => {},
    listNotes: async () =>
      paths.map((path) => ({ path, title: null, aliases: [] })),
    recentVaults: async () => [],
    lastVault: undefined,
    watchConnection: () => () => {},
    listSnippets: async () => [],
    listPlugins: async () => [],
    hasSettings: async () => true,
    readLayout: async () => null,
    unreadable: async () => [],
    readSettings: async () => ({
      ignore: [],
      noteNameCollisions: "warn",
      linkTarget: "shortest",
      doubleBracket: false,
      snippets: [],
      enabledPlugins: [],
    }),
    watchVault(onDelta: (typeof told)[number]) {
      told.push(onDelta)
      return () => {
        told = told.filter((one) => one !== onDelta)
      }
    },
  }
  // What else the app asks for has no answer.
  const client = new Proxy(known as unknown as Client, {
    get: (methods, method) =>
      method in known ? methods[method as keyof Client] : async () => undefined,
  })
  return {
    client,
    change(path: string, icon: string | undefined) {
      icons[path] = icon
      const delta = { added: [], changed: [path], removed: [] }
      for (const tell of told) tell(delta)
    },
  }
}

const iconProperty = (value: string) => [{ key: "icon", value }]

const iconIn = (element: Element) =>
  element.querySelector("[data-text-icon]")?.textContent ??
  /lucide-(\S+)/.exec(
    element.querySelector("svg.lucide")?.getAttribute("class") ?? "",
  )?.[1]

it("shows a note's icon in each place, and its new one after a change", async () => {
  const user = userEvent.setup()
  const { client, change } = vaultWith({
    "Ideas.typ": "Hello World",
    "Plain.typ": undefined,
  })
  render(
    <App
      client={client}
      pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
    />,
  )
  await user.click(await screen.findByRole("button", { name: /Open folder/ }))
  const tree = await screen.findByRole("tree")
  const row = within(tree).getByRole("treeitem", { name: /Ideas/ })
  const plain = within(tree).getByRole("treeitem", { name: /Plain/ })
  await waitFor(() => expect(iconIn(row)).toBe("HW"))
  expect(iconIn(plain)).toBe("file-text")

  await user.click(within(row).getByRole("button", { name: "Ideas" }))
  const tab = await screen.findByRole("tab", { name: "Ideas" })
  expect(iconIn(tab)).toBe("HW")

  await user.keyboard("{Control>}o{/Control}")
  const dialog = await screen.findByRole("dialog", { name: "Quick open" })
  const entry = await within(dialog).findByRole("button", { name: /Ideas/ })
  expect(iconIn(entry)).toBe("HW")

  act(() => change("Ideas.typ", "book-open"))
  for (const place of [row, tab, entry])
    await waitFor(() => expect(iconIn(place)).toBe("book-open"))

  act(() => change("Ideas.typ", undefined))
  for (const place of [row, tab, entry])
    await waitFor(() => expect(iconIn(place)).toBe("file-text"))
})

it("suggests icons by name, and what is picked is the property's value", async () => {
  const user = userEvent.setup()
  const saved: unknown[] = []
  render(
    <PropertiesPanel
      onMove={() => {}}
      read={{
        properties: [{ key: "icon", value: "map" }],
        title: null,
        header: null,
        error: null,
      }}
      readOnly={false}
      onChange={(properties) => saved.push(properties)}
    />,
  )
  const field = screen.getByRole("combobox", { name: "icon" })
  await user.clear(field)
  await user.type(field, "book-op")
  const option = await screen.findByRole("option", { name: "book-open" })
  expect(iconIn(option)).toBe("book-open")
  await user.click(option)
  expect(saved).toEqual([iconProperty("book-open")])

  await user.clear(field)
  await user.type(field, "tv")
  await user.keyboard("{ArrowDown}{Enter}")
  expect(saved.slice(1)).toEqual([iconProperty("lucide:tv")])

  await user.clear(field)
  await user.type(field, "42{Enter}")
  expect(saved.slice(2)).toEqual([iconProperty("42")])
})
