import { EditorView } from "@codemirror/view"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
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

    await waitFor(() => expect(write).toHaveBeenCalledWith("src/main.rs", "ab"))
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
})
