import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { Engine } from "@rocky/engine"
import type { SelectedFilesHost } from "@rocky/client"
import { expect, it, vi } from "vitest"
import type { OpenEditor } from "./use-autosave.ts"
import { isSelectedTypst, SelectedTypstTab } from "./selected-typst-tab.tsx"

vi.mock("./note-editor.tsx", () => ({
  NoteEditor: (props: {
    text: string
    onChange: (text: string) => void
    links: { resolve: (target: string) => Promise<string> }
  }) => (
    <>
      <textarea
        aria-label="editor"
        defaultValue={props.text}
        onChange={(e) => props.onChange(e.target.value)}
      />
      <button onClick={() => void props.links.resolve("vault-note")}>
        Resolve
      </button>
    </>
  ),
}))

it("routes Typst names regardless of extension case", () => {
  expect(isSelectedTypst("note.TYP")).toBe(true)
  expect(isSelectedTypst("note.md")).toBe(false)
  expect(isSelectedTypst(".typ")).toBe(false)
})

it("reads and saves the selected handle", async () => {
  const selected = {
    pick: vi.fn<SelectedFilesHost["pick"]>(),
    open: vi.fn<SelectedFilesHost["open"]>(),
    read: vi.fn<SelectedFilesHost["read"]>(async () =>
      new TextEncoder().encode("before"),
    ),
    write: vi.fn<SelectedFilesHost["write"]>(async () => {}),
  }
  const saveRef: { current: OpenEditor | undefined } = { current: undefined }
  render(
    <SelectedTypstTab
      selected={selected}
      file={{ path: "handle", name: "note.typ", outside: true }}
      engine={{} as Engine}
      theme="light"
      saveRef={saveRef}
    />,
  )
  const editor = await screen.findByLabelText("editor")
  expect((editor as HTMLTextAreaElement).value).toBe("before")
  fireEvent.change(editor, { target: { value: "after" } })
  await saveRef.current?.flush()
  await waitFor(() =>
    expect(selected.write).toHaveBeenCalledWith(
      "handle",
      new TextEncoder().encode("after"),
    ),
  )
  expect(selected.read).toHaveBeenCalledWith("handle")
})

it("rejects invalid UTF-8 instead of opening an editable document", async () => {
  const selected: SelectedFilesHost = {
    pick: vi.fn<SelectedFilesHost["pick"]>(),
    open: vi.fn<SelectedFilesHost["open"]>(),
    read: vi.fn<SelectedFilesHost["read"]>(async () => new Uint8Array([255])),
    write: vi.fn<SelectedFilesHost["write"]>(),
  }
  const { container } = render(
    <SelectedTypstTab
      selected={selected}
      file={{ path: "handle", name: "note.typ", outside: true }}
      engine={{} as Engine}
      theme="light"
    />,
  )
  expect(await screen.findByText(/File could not be opened/)).toBeTruthy()
  expect(container.querySelector("textarea")).toBeNull()
})
