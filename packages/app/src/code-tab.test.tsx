import { undo } from "@codemirror/commands"
import { EditorView } from "@codemirror/view"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { CodeTab } from "./code-tab.tsx"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const file = { path: "src/main.rs", name: "main.rs" }

type Read = (path: string) => Promise<string>
type Write = (path: string, text: string) => Promise<void>
type Saved = (path: string, text: string) => void

function viewOf(container: HTMLElement): EditorView {
  const dom = container.querySelector<HTMLElement>(".cm-editor")
  const view = dom && EditorView.findFromDOM(dom)
  if (!view) throw new Error("no editor view")
  return view
}

function typeAtEnd(view: EditorView, text: string) {
  view.dispatch({ changes: { from: view.state.doc.length, insert: text } })
}

describe("CodeTab", () => {
  it("shows the file's text with syntax highlighting for its language", async () => {
    const read = vi.fn<Read>().mockResolvedValue("fn main() {}\n")
    const { container } = render(
      <CodeTab file={file} read={read} write={vi.fn<Write>()} />,
    )

    await waitFor(() =>
      expect(viewOf(container).state.doc.toString()).toBe("fn main() {}\n"),
    )
    expect(read).toHaveBeenCalledWith("src/main.rs")
    // The Rust grammar loads lazily; once in, keywords carry highlight classes.
    await waitFor(() =>
      expect(container.querySelector(".tok-keyword")).not.toBeNull(),
    )
  })

  it.each([
    ["CRLF", "a\r\nb\r\n", "a\r\nb\r\nc\r\nd"],
    ["LF", "a\nb\n", "a\nb\nc\nd"],
    ["mixed", "a\r\nb\nc\r\n", "a\r\nb\nc\r\nc\r\nd"],
  ])("keeps the line endings of a %s file", async (_name, text, after) => {
    const write = vi.fn<Write>().mockResolvedValue(undefined)
    const { container } = render(
      <CodeTab file={file} read={async () => text} write={write} />,
    )
    await waitFor(() => viewOf(container))

    typeAtEnd(viewOf(container), "c\nd")

    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(file.path, after, expect.any(String)),
    )
  })

  it("does not take a CRLF file read again for a changed one", async () => {
    const onText = vi.fn<(text: string) => void>()
    const tab = (revision: number) => (
      <CodeTab
        file={file}
        read={async () => "a\r\nb\r\n"}
        write={vi.fn<Write>()}
        revision={revision}
        onText={onText}
      />
    )
    const { container, rerender } = render(tab(0))
    await waitFor(() => viewOf(container))
    viewOf(container).dispatch({ selection: { anchor: 2 } })
    rerender(tab(1))
    await act(async () => {})
    expect(viewOf(container).state.selection.main.head).toBe(2)
    expect(onText).toHaveBeenCalledTimes(1)
  })

  it("undo leaves line endings that were changed outside", async () => {
    const write = vi.fn<Write>().mockResolvedValue(undefined)
    let text = "a\nb\n"
    const tab = (revision: number) => (
      <CodeTab
        file={file}
        read={async () => text}
        write={write}
        revision={revision}
      />
    )
    const { container, rerender } = render(tab(0))
    await waitFor(() => viewOf(container))
    text = "a\r\nb\r\n"
    rerender(tab(1))
    await act(async () => {})
    undo(viewOf(container))
    typeAtEnd(viewOf(container), "c")
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        file.path,
        "a\r\nb\r\nc",
        expect.any(String),
      ),
    )
  })

  it("opens plain text without a language", async () => {
    const { container } = render(
      <CodeTab
        file={{ path: "todo.txt", name: "todo.txt" }}
        read={async () => "buy milk"}
        write={vi.fn<Write>()}
      />,
    )

    await waitFor(() =>
      expect(viewOf(container).state.doc.toString()).toBe("buy milk"),
    )
    expect(container.querySelector(".tok-keyword")).toBeNull()
  })

  it("saves the whole text once typing pauses and reports the save", async () => {
    const write = vi.fn<Write>().mockResolvedValue(undefined)
    const onSaved = vi.fn<Saved>()
    const { container } = render(
      <CodeTab
        file={file}
        read={async () => "fn main() {}\n"}
        write={write}
        onSaved={onSaved}
      />,
    )
    await waitFor(() =>
      expect(viewOf(container).state.doc.length).toBeGreaterThan(0),
    )
    vi.useFakeTimers()

    act(() => typeAtEnd(viewOf(container), "// done\n"))
    expect(write).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })

    expect(write).toHaveBeenCalledExactlyOnceWith(
      "src/main.rs",
      "fn main() {}\n// done\n",
      "fn main() {}\n",
    )
    expect(onSaved).toHaveBeenCalledWith(
      "src/main.rs",
      "fn main() {}\n// done\n",
    )
    expect(screen.getByText("Saved")).toBeTruthy()
  })

  it("saves pending edits when it closes", async () => {
    const write = vi.fn<Write>().mockResolvedValue(undefined)
    const view = render(
      <CodeTab file={file} read={async () => "a"} write={write} />,
    )
    await waitFor(() =>
      expect(viewOf(view.container).state.doc.toString()).toBe("a"),
    )

    act(() => typeAtEnd(viewOf(view.container), "b"))
    view.unmount()

    await waitFor(() =>
      expect(write).toHaveBeenCalledWith("src/main.rs", "ab", "a"),
    )
  })

  it("keeps edits not saved yet as the file changes outside the tab", async () => {
    let disk = "one\ntwo\n"
    const props = {
      file,
      read: async () => disk,
      write: async (_path: string, text: string) => {
        disk = text
      },
    }
    const { container, rerender } = render(<CodeTab {...props} />)
    await waitFor(() => expect(viewOf(container)).toBeTruthy())
    const view = viewOf(container)
    act(() => view.dispatch({ changes: { from: 0, insert: "typed " } }))
    disk = "one\ntwo there\n"
    rerender(<CodeTab {...props} revision={1} />)
    await waitFor(() => expect(disk).toBe("typed one\ntwo there\n"))
    expect(view.state.doc.toString()).toBe("typed one\ntwo there\n")
  })

  it("reloads the text when the file changed outside the tab, without saving it back", async () => {
    let disk = "one"
    const write = vi.fn<Write>().mockResolvedValue(undefined)
    const read = vi.fn<Read>(async () => disk)
    const view = render(
      <CodeTab file={file} read={read} write={write} revision={0} />,
    )
    await waitFor(() =>
      expect(viewOf(view.container).state.doc.toString()).toBe("one"),
    )

    disk = "two"
    view.rerender(
      <CodeTab file={file} read={read} write={write} revision={1} />,
    )

    await waitFor(() =>
      expect(viewOf(view.container).state.doc.toString()).toBe("two"),
    )
    vi.useFakeTimers()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(write).not.toHaveBeenCalled()
  })

  it("says so when the file cannot be read", async () => {
    render(
      <CodeTab
        file={file}
        read={async () => {
          throw new Error("main.rs is no longer in the vault.")
        }}
        write={vi.fn<Write>()}
      />,
    )

    expect((await screen.findByRole("alert")).textContent).toContain(
      "no longer in the vault",
    )
  })

  it("reads the file again on request", async () => {
    const read = vi
      .fn<Read>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue("fn main() {}")
    const { container } = render(
      <CodeTab file={file} read={read} write={vi.fn<Write>()} />,
    )
    await screen.findByRole("alert")
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    await waitFor(() =>
      expect(viewOf(container).state.doc.toString()).toBe("fn main() {}"),
    )
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("keeps the open text when a later read fails, and says why", async () => {
    const read = vi
      .fn<Read>()
      .mockResolvedValueOnce("one")
      .mockRejectedValue(new Error("main.rs is no longer in the vault."))
    const write = vi.fn<Write>()
    const view = render(
      <CodeTab file={file} read={read} write={write} revision={0} />,
    )
    await waitFor(() =>
      expect(viewOf(view.container).state.doc.toString()).toBe("one"),
    )
    view.rerender(
      <CodeTab file={file} read={read} write={write} revision={1} />,
    )
    expect((await screen.findByRole("alert")).textContent).toContain(
      "no longer in the vault",
    )
    expect(viewOf(view.container).state.doc.toString()).toBe("one")
  })

  it("keeps edits that could not be saved and saves them on request", async () => {
    const write = vi
      .fn<Write>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined)
    const { container } = render(
      <CodeTab file={file} read={async () => "a"} write={write} />,
    )
    await waitFor(() =>
      expect(viewOf(container).state.doc.toString()).toBe("a"),
    )
    act(() => typeAtEnd(viewOf(container), "b"))

    expect((await screen.findByRole("alert")).textContent).toContain(
      "disk full",
    )
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByText("Saved")).toBeTruthy()
    expect(write).toHaveBeenLastCalledWith("src/main.rs", "ab", "a")
    expect(screen.queryByRole("alert")).toBeNull()
  })
})
