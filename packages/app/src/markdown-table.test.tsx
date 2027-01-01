import { EditorView } from "@codemirror/view"
import type { VaultDelta } from "@rocky/client"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import {
  deleteColumn,
  insertColumn,
  insertRow,
  moveColumn,
  moveRow,
  readTable,
  setAlign,
  setCell,
  type TableChange,
  type TableEdit,
  type TableModel,
} from "./markdown-table-model.ts"
import { MarkdownTab } from "./markdown-tab.tsx"

afterEach(cleanup)

// jsdom lays nothing out; CodeMirror asks where a line's text is.
Range.prototype.getClientRects = () => document.body.getClientRects()

function edited(
  source: string,
  edit: (model: TableModel) => TableChange[] | TableEdit | null,
) {
  const model = readTable(source)
  if (!model) throw new Error("Not a table")
  const result = edit(model)
  const changes = Array.isArray(result) ? result : (result?.changes ?? [])
  let text = source
  for (const { from, to, insert } of changes.toReversed())
    text = text.slice(0, from) + insert + text.slice(to)
  return text
}

const PADDED =
  "| Name  | Age |\n| :---- | --: |\n| Ada   | 36  |\n| Alan  | 41  |"

describe("edits of a table's source", () => {
  it("reads only what is a table", () => {
    expect(readTable("a | b\n-|-")?.columns).toBe(2)
    expect(readTable("a | b\n---")).toBeNull()
    expect(readTable("a\n---")).toBeNull()
    expect(readTable("a | b")).toBeNull()
  })

  it("changes a cell's text and nothing else", () => {
    expect(edited(PADDED, (table) => setCell(table, 1, 0, "Ida"))).toBe(
      PADDED.replace("Ada", "Ida"),
    )
    expect(edited("|a|\n|-|\n||", (table) => setCell(table, 1, 0, "x"))).toBe(
      "|a|\n|-|\n| x |",
    )
  })

  it("adds the pipes a row needs to keep its cells", () => {
    const bare = "a | b\n-|-\n1 | 2"
    expect(edited(bare, (table) => setCell(table, 1, 0, ""))).toBe(
      "a | b\n-|-\n|  | 2 |",
    )
    expect(edited(bare, (table) => setCell(table, 1, 0, "- x"))).toBe(
      "a | b\n-|-\n| - x | 2 |",
    )
    expect(
      edited("|a|b|\n|-|-|\n|1|", (table) => setCell(table, 1, 1, "2")),
    ).toBe("|a|b|\n|-|-|\n|1| 2 |")
  })

  it("keeps a backslash at a cell's end from escaping the pipe", () => {
    expect(
      edited("|a|\n|-|\n|b|", (table) => setCell(table, 1, 0, "c\\")),
    ).toBe("|a|\n|-|\n|c\\ |")
  })

  it("adds and moves rows inside quotes and with Windows line breaks", () => {
    const quoted = "| a |\r\n> |---|\r\n> | 1 |\r\n> | 2 |"
    expect(edited(quoted, (table) => insertRow(table, 2))).toBe(
      "| a |\r\n> |---|\r\n> | 1 |\r\n> |  |\r\n> | 2 |",
    )
    expect(edited(quoted, (table) => moveRow(table, 1, 2))).toBe(
      "| a |\r\n> |---|\r\n> | 2 |\r\n> | 1 |",
    )
    expect(edited(quoted, (table) => moveRow(table, 1, 0))).toBe(quoted)
  })

  it("moves and deletes columns with their alignment and escaped pipes", () => {
    const source = "| a | b |\n|:-:|---|\n| `x\\|y` | 2 |\n| 3 |"
    expect(edited(source, (table) => moveColumn(table, 0, 1))).toBe(
      "| b | a |\n|---|:-:|\n| 2 | `x\\|y` |\n|  | 3 |",
    )
    expect(edited(source, (table) => deleteColumn(table, 1))).toBe(
      "| a |\n|:-:|\n| `x\\|y` |\n| 3 |",
    )
    expect(edited(source, (table) => insertColumn(table, 1))).toBe(
      "| a |  | b |\n|:-:| --- |---|\n| `x\\|y` |  | 2 |\n| 3 |  |",
    )
  })

  it("keeps a table when columns some rows lack are deleted", () => {
    expect(
      edited("| a | b |\n|---|---|\n| 3 |\n| 1 | 2 |", (table) =>
        deleteColumn(table, 0),
      ),
    ).toBe("| b |\n|---|\n|  |\n| 2 |")
    const wide = "| a |\n|---|\n| 1 | 2 |"
    expect(edited(wide, (table) => deleteColumn(table, 0))).toBe(wide)
    expect(edited(wide, (table) => deleteColumn(table, 1))).toBe(
      "| a |\n|---|\n| 1 |",
    )
  })

  it("aligns a column in the row of dashes alone, at its width", () => {
    expect(edited(PADDED, (table) => setAlign(table, 0, "center"))).toBe(
      PADDED.replace(":----", ":---:"),
    )
  })
})

const NOTE = "| a | b |\n|---|---|\n| 1 | 2 |\n"

function openTab(text = NOTE) {
  let changed: ((delta: VaultDelta) => void) | undefined
  const files = new Map([["Home.md", text]])
  render(
    <MarkdownTab
      client={{
        readFile: async (path) =>
          new TextEncoder().encode(files.get(path) ?? ""),
        writeFile: async (path, next) => {
          files.set(path, next)
        },
        readProperties: async () => ({
          properties: [],
          title: null,
          error: null,
          header: null,
        }),
        writeProperties: async (before) => before,
        resolveLink: async () => ({ status: "missing", heading: null }),
        watchVault: (listener) => {
          changed = listener
          return () => {}
        },
      }}
      file={{ path: "Home.md", name: "Home.md" }}
      onFollowLink={() => {}}
    />,
  )
  return { files, change: (delta: VaultDelta) => act(() => changed?.(delta)) }
}

/** Opens a note with the cursor at the mark, presses keys and reads it. */
async function press(marked: string, keys: string) {
  const at = marked.indexOf("¦")
  openTab(marked.replace("¦", ""))
  const user = userEvent.setup()
  await screen.findAllByRole("table")
  const note = EditorView.findFromDOM(
    document.querySelector<HTMLElement>(".cm-editor") as HTMLElement,
  )
  if (!note) throw new Error("No editor")
  act(() => {
    note.focus()
    note.dispatch({ selection: { anchor: at } })
  })
  if (keys) await user.keyboard(keys)
  return note
}

describe("a table in a Markdown note", () => {
  it("keeps the cell being written when another file changes", async () => {
    const { change, files } = openTab()
    const user = userEvent.setup()
    await user.click(await screen.findByRole("cell", { name: "1" }))
    const cell = await screen.findByRole("textbox", { name: "a, row 1" })
    expect(document.activeElement).toBe(cell)

    change({ added: ["Other.md"], changed: [], removed: [] })

    expect(screen.getByRole("textbox", { name: "a, row 1" })).toBe(cell)
    expect(document.activeElement).toBe(cell)
    const editor = EditorView.findFromDOM(cell)
    act(() =>
      editor?.dispatch({
        changes: { from: 1, insert: "|\n5 " },
        userEvent: "input.type",
      }),
    )
    await waitFor(
      () =>
        expect(files.get("Home.md")).toBe(
          "| a | b |\n|---|---|\n| 1\\|<br>5 | 2 |\n",
        ),
      { timeout: 2000 },
    )
  })

  it("draws a highlight in its colour, without the emoji that gives it", async () => {
    await press("| a |\n|---|\n| ==🔴red== ==plain== |\n\n¦", "")
    const marks = [...document.querySelectorAll("td mark")]
    expect(
      marks.map((mark) => [
        mark.textContent,
        mark.getAttribute("data-highlight"),
      ]),
    ).toEqual([
      ["red", "red"],
      ["plain", null],
    ])
  })

  it("takes the note's new text into the cell being written", async () => {
    openTab()
    const user = userEvent.setup()
    await user.click(await screen.findByRole("cell", { name: "2" }))
    const cell = await screen.findByRole("textbox", { name: "b, row 1" })
    const note = EditorView.findFromDOM(
      document.querySelector<HTMLElement>(".cm-editor") as HTMLElement,
    )
    act(() =>
      note?.dispatch({
        changes: { from: NOTE.indexOf("2"), insert: "1" },
      }),
    )
    expect(cell.textContent).toBe("12")
  })

  const TABLE = "| a |\n|---|\n| 1 |"

  it.each([
    ["Backspace", `${TABLE}\n\n¦para`, "{Backspace}"],
    ["Delete", `${TABLE}\n\n¦para`.replace("\n¦", "¦\n"), "{Delete}"],
    ["moving a line up", `${TABLE}\n\n¦para`, "{Alt>}{ArrowUp}{/Alt}"],
    ["moving a line down", `¦para\n${TABLE}`, "{Alt>}{ArrowDown}{/Alt}"],
    ["deleting a word", `${TABLE}\n¦# para`, "{Control>}{Backspace}{/Control}"],
  ])("%s never joins a line to a table", async (_name, marked, keys) => {
    const note = await press(marked, keys)
    expect(note.state.doc.toString()).toBe(marked.replace("¦", ""))
  })

  it("text typed below a table in a callout stays out of it", async () => {
    const quoted = "> [!note]\n> | a |\n> |---|\n> | 1 |\n> "
    const note = await press(`${quoted}¦\n> end`, "")
    act(() =>
      note.dispatch({
        ...note.state.replaceSelection("t"),
        userEvent: "input.type",
      }),
    )
    expect(note.state.doc.toString()).toBe(`${quoted.trimEnd()}\n> t\n> end`)
  })

  it("undo stays in a cell its row did not have", async () => {
    openTab("| a | b | c |\n|---|---|---|\n| 1 |\n")
    const user = userEvent.setup()
    const cells = await screen.findAllByRole("cell")
    await user.click(cells[2] as HTMLElement)
    const cell = await screen.findByRole("textbox", { name: "c, row 1" })
    const editor = EditorView.findFromDOM(cell)
    act(() =>
      editor?.dispatch({
        changes: { from: 0, insert: "z" },
        userEvent: "input.type",
      }),
    )
    await user.keyboard("{Control>}z{/Control}")
    expect(document.activeElement?.getAttribute("aria-label")).toBe("c, row 1")
    expect(document.activeElement?.textContent).toBe("")
  })
})
