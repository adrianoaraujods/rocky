import { undo } from "@codemirror/commands"
import { EditorView } from "@codemirror/view"
import type { SelectedFilesHost } from "@rocky/client"
import type { Engine } from "@rocky/engine"
import {
  act,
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
import { encode, memoryVault } from "./test-vault.ts"

// One file in two tabs of a window: what is typed in either is kept.

// Whole flows through the app take a while on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

beforeAll(() => layOutWindow())
afterEach(cleanup)

const textRect = {
  x: 0,
  y: 0,
  top: 0,
  right: 10,
  bottom: 20,
  left: 0,
  width: 10,
  height: 20,
  toJSON: () => ({}),
} satisfies DOMRect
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

type Vault = ReturnType<typeof memoryVault>
type User = ReturnType<typeof userEvent.setup>

async function start(
  vault: Vault,
  selectedFiles?: SelectedFilesHost,
): Promise<User> {
  const user = userEvent.setup()
  render(
    <App
      client={vault.client}
      engine={engine}
      selectedFiles={selectedFiles}
      pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
    />,
  )
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
  return user
}

const tree = () => within(screen.getByRole("navigation", { name: "Vault" }))

const openFromTree = async (user: User, name: string) =>
  openInNewTab(user, await tree().findByRole("button", { name }))

/** The editors on screen that hold `text`, in the order of their panels. */
const editorsWith = (text: string): EditorView[] =>
  [...document.querySelectorAll<HTMLElement>(".cm-editor")]
    .flatMap((dom) => EditorView.findFromDOM(dom) ?? [])
    .filter((view) => view.state.doc.toString().includes(text))

const nothing = () => {}

const textIn = (view: EditorView) => view.state.doc.toString()

function typeAt(view: EditorView, from: number, text: string) {
  act(() =>
    view.dispatch({
      changes: { from, insert: text },
      selection: { anchor: from + text.length },
      userEvent: "input.type",
    }),
  )
}
const typeAtEnd = (view: EditorView, text: string) =>
  typeAt(view, view.state.doc.length, text)

async function chooseOnTab(user: User, tab: HTMLElement, item: string) {
  fireEvent.contextMenu(tab, { clientX: 5, clientY: 5 })
  await user.click(await screen.findByRole("menuitem", { name: item }))
}

/** Splits the tab named `name`, and gives the editors of both. */
async function splitTwo(
  user: User,
  name: string | RegExp,
  text: string,
): Promise<[EditorView, EditorView]> {
  await chooseOnTab(
    user,
    await screen.findByRole("tab", { name }),
    "Split right",
  )
  const both = await waitFor(() => {
    const found = editorsWith(text)
    expect(found).toHaveLength(2)
    return found
  })
  expect(screen.getAllByRole("tab", { name })).toHaveLength(2)
  return [both[0], both[1]]
}

const KINDS = [
  { kind: "Typst note", path: "Home.typ", tab: "Home", source: false },
  { kind: "Markdown note", path: "Home.md", tab: "Home.md", source: false },
  { kind: "code file", path: "main.rs", tab: "main.rs", source: false },
  { kind: "note's source", path: "Home.typ", tab: "Home.typ", source: true },
]

describe.each(KINDS)("a $kind in two tabs", ({ path, tab, source }) => {
  const text = "First line\nLast line\n"

  async function open() {
    const vault = memoryVault({ [path]: text })
    const user = await start(vault)
    await openFromTree(user, path.replace(/\.(typ|md)$/, ""))
    await waitFor(() => expect(editorsWith("First")).toHaveLength(1))
    if (source) {
      await user.keyboard("{Control>}p{/Control}")
      await user.click(await screen.findByRole("button", { name: /as source/ }))
      const note = await screen.findByRole("tab", { name: "Home" })
      await screen.findByRole("tab", { name: tab })
      await user.pointer({ target: note, keys: "[MouseMiddle]" })
      await waitFor(() => {
        if (screen.queryByRole("tab", { name: "Home" }))
          throw new Error("the note is still open")
      })
    }
    const [one, two] = await splitTwo(user, tab, "First")
    return { vault, user, one, two }
  }

  it("shows in both at once what is typed in either", async () => {
    const { vault, one, two } = await open()

    typeAtEnd(one, "one")
    expect(textIn(two)).toBe(`${text}one`)
    typeAtEnd(two, " two")
    expect(textIn(one)).toBe(`${text}one two`)
    typeAt(one, 0, "0 ")

    const all = `0 ${text}one two`
    expect(textIn(two)).toBe(all)
    await waitFor(() => expect(vault.files[path]).toBe(all))
    expect(textIn(one)).toBe(all)
    expect(textIn(two)).toBe(all)
  })

  it("keeps what is typed in one while the other saves", async () => {
    const { vault, one, two } = await open()
    let finish = nothing
    const slow = () => new Promise<void>((done) => (finish = done))
    vault.before.writeNote = slow
    vault.before.writeFile = slow
    typeAtEnd(one, "one")
    await new Promise((done) => setTimeout(done, 500))
    vault.before.writeNote = undefined
    vault.before.writeFile = undefined

    typeAtEnd(two, " two")
    await new Promise((done) => setTimeout(done, 500))
    finish()

    const all = `${text}one two`
    await waitFor(() => expect(vault.files[path]).toBe(all))
    await new Promise((done) => setTimeout(done, 500))
    expect(vault.files[path]).toBe(all)
    expect(textIn(one)).toBe(all)
    expect(textIn(two)).toBe(all)
  })

  it("saves from the other tab what one could not", async () => {
    const { vault, user, one, two } = await open()
    vault.failing.add(path)
    typeAtEnd(one, "one")
    await screen.findByText(/disk full/)
    vault.failing.delete(path)

    typeAtEnd(two, " two")
    await waitFor(() => expect(vault.files[path]).toBe(`${text}one two`))
    expect(screen.queryByText(/disk full/)).toBeNull()

    await chooseOnTab(
      user,
      screen.getAllByRole("tab", { name: tab })[0],
      "Close",
    )
    await waitFor(() => expect(one.dom.isConnected).toBe(false))
    typeAtEnd(two, " three")
    await waitFor(() => expect(vault.files[path]).toBe(`${text}one two three`))
  })

  it("discards in both what could not be saved", async () => {
    const { vault, user, one, two } = await open()
    vault.failing.add(path)
    typeAtEnd(one, "one")
    await screen.findByText(/disk full/)

    await user.click(screen.getByRole("button", { name: /Discard/ }))

    expect(textIn(one)).toBe(text)
    expect(textIn(two)).toBe(text)
    vault.failing.delete(path)
    typeAtEnd(two, "two")
    await waitFor(() => expect(vault.files[path]).toBe(`${text}two`))
    expect(textIn(one)).toBe(`${text}two`)
  })

  it("takes what another program writes, along with the edits", async () => {
    const { vault, one, two } = await open()
    typeAtEnd(one, "one")
    await vault.changedOutside(path, `Theirs\n${text}`)

    const all = `Theirs\n${text}one`
    await waitFor(() => expect(vault.files[path]).toBe(all))
    await new Promise((done) => setTimeout(done, 500))
    expect(vault.files[path]).toBe(all)
    expect(textIn(one)).toBe(all)
    expect(textIn(two)).toBe(all)
  })

  it("undoes in each what was typed there", async () => {
    const { vault, one, two } = await open()
    typeAtEnd(one, "one")
    typeAt(two, 0, "two ")

    act(() => void undo(one))

    expect(textIn(one)).toBe(`two ${text}`)
    expect(textIn(two)).toBe(`two ${text}`)
    await waitFor(() => expect(vault.files[path]).toBe(`two ${text}`))
  })
})

describe.each(["Plan.typ", "Plan.md", "plan.rs"])(
  "%s, from outside the vault, in two tabs",
  (name) => {
    async function open() {
      const disk = { text: "text\n" }
      const user = await start(memoryVault({}), {
        pick: async () => ({ id: "handle-1", name }),
        open: async () => {},
        read: async () => encode(disk.text),
        write: async (_id, contents) => {
          disk.text =
            typeof contents === "string"
              ? contents
              : new TextDecoder().decode(contents)
        },
      })
      await user.keyboard("{Control>}p{/Control}")
      await user.click(
        await screen.findByRole("button", { name: /^Open file/ }),
      )
      const [one, two] = await splitTwo(user, /[Pp]lan/, "text")
      return { disk, one, two }
    }

    it("keeps what is typed in either", async () => {
      const { disk, one, two } = await open()

      typeAtEnd(one, "one")
      await waitFor(() => expect(disk.text).toBe("text\none"))
      typeAtEnd(two, " two")
      typeAt(one, 0, "0 ")

      await waitFor(() => expect(disk.text).toBe("0 text\none two"))
      expect(textIn(two)).toBe("0 text\none two")
    })
  },
)

it("keeps what is typed in two tabs while their file is renamed", async () => {
  const vault = memoryVault({ "Home.typ": "text\n" })
  const user = await start(vault)
  await openFromTree(user, "Home")
  await waitFor(() => expect(editorsWith("text")).toHaveLength(1))
  const [one, two] = await splitTwo(user, "Home", "text")
  vault.before.rename = async () => {
    typeAtEnd(one, "one")
    typeAtEnd(two, " two")
  }

  await user.click(tree().getByRole("button", { name: "Rename Home" }))
  const field = tree().getByRole("textbox", { name: "New name for Home" })
  await user.clear(field)
  await user.type(field, "House{Enter}")

  await waitFor(() => expect(vault.files["House.typ"]).toBe("text\none two"))
  expect(vault.files["Home.typ"]).toBeUndefined()
  expect(await screen.findAllByRole("tab", { name: "House" })).toHaveLength(2)
  await waitFor(() => expect(editorsWith("text\none two")).toHaveLength(2))
})
