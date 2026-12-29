// How the tools behave as a family, and the parts each adds to it. The tools
// inside the app are covered by their own files.

import type { Client, SearchResult, TreeNode, VaultRef } from "@rocky/client"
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
import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { BacklinksPanel } from "./backlinks-panel.tsx"
import { BookmarksPanel } from "./bookmarks-panel.tsx"
import { SearchPanel, type SearchPanelProps } from "./search-panel.tsx"
import { TocPanel } from "./toc-panel.tsx"
import { noteLabels, ToolPanel, ToolRow } from "./tool-panel.tsx"

afterEach(cleanup)

const clientWith = (calls: Partial<Client>) => calls as Client
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const nothing = () => {}
const files = () => screen.getAllByRole("button", { name: /^N\d/ }).length

const hit = (path: string, ...contexts: string[]): SearchResult => ({
  path,
  matches: contexts.map((context, index) => ({ line: index + 1, context })),
})

function Search(props: Partial<SearchPanelProps> & { client: Client }) {
  const [query, setQuery] = useState(props.query ?? "")
  return (
    <SearchPanel
      onOpen={nothing}
      {...props}
      query={query}
      onQueryChange={setQuery}
    />
  )
}
const input = () => screen.getByLabelText("Search notes")

/** A promise answered by hand. */
function deferred<T>() {
  let resolve: (value: T) => void = nothing
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe("a tool's rows", () => {
  it("are one Tab stop, and the arrow keys, Home and End move between them", async () => {
    const user = userEvent.setup()
    render(
      <>
        <ToolPanel label="Tool">
          <ToolRow>One</ToolRow>
          <ToolRow aria-current>Two</ToolRow>
          <ToolRow>Three</ToolRow>
        </ToolPanel>
        <button type="button">After</button>
      </>,
    )
    await user.tab()
    expect(document.activeElement).toBe(button("Two"))
    await user.keyboard("{ArrowDown}")
    expect(document.activeElement).toBe(button("Three"))
    await user.keyboard("{ArrowDown}")
    expect(document.activeElement).toBe(button("Three"))
    await user.keyboard("{Home}")
    expect(document.activeElement).toBe(button("One"))
    await user.keyboard("{End}")
    await user.tab()
    expect(document.activeElement).toBe(button("After"))
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(button("Three"))
  })

  it("keep a note's extension when two would read the same", () => {
    const paths = ["A/Ideas.typ", "A/Ideas.md", "B/Ideas.typ"]
    expect(paths.map(noteLabels(paths))).toEqual([
      "Ideas.typ",
      "Ideas.md",
      "Ideas",
    ])
  })
})

describe("the search tool", () => {
  it("lists many files a part at a time", async () => {
    const hits = Array.from({ length: 250 }, (_, n) => hit(`N${n}.typ`, "word"))
    render(
      <Search client={clientWith({ search: async () => hits })} query="word" />,
    )
    fireEvent.click(
      await screen.findByRole("button", { name: /150 other files/ }),
    )
    expect(files()).toBe(200)
    fireEvent.click(screen.getByRole("button", { name: /50 other files/ }))
    expect(files()).toBe(250)
    expect(screen.queryByRole("button", { name: /other file/ })).toBeNull()
    expect(screen.getByText("250 lines in 250 files")).toBeTruthy()
  })

  it("marks the match and says how much was found", async () => {
    const client = clientWith({
      search: async () => [
        hit("Work/Plan.typ", "First Milestone", "milestone"),
      ],
    })
    render(
      <Search client={client} query="milestone" currentPath="Work/Plan.typ" />,
    )

    const row = await screen.findByRole("button", { name: /Plan.*Work/ })
    expect(
      [...row.querySelectorAll("mark")].map((mark) => mark.textContent),
    ).toEqual(["Milestone", "milestone"])
    expect(screen.getByText("2 lines in 1 file")).toBeTruthy()
    expect(row.getAttribute("aria-current")).toBe("true")
  })

  it("keeps matching results while typing, and never one that does not match", async () => {
    const user = userEvent.setup()
    const answers = new Map<
      string,
      ReturnType<typeof deferred<SearchResult[]>>
    >()
    const client = clientWith({
      search: (query) => {
        const answer = deferred<SearchResult[]>()
        answers.set(query, answer)
        return answer.promise
      },
    })
    render(<Search client={client} />)

    await user.type(input(), "mile")
    expect(screen.getByText("Searching…")).toBeTruthy()
    await waitFor(() => expect(answers.has("mile")).toBe(true))
    await act(async () =>
      answers
        .get("mile")
        ?.resolve([hit("A.typ", "a mile"), hit("B.typ", "smiles")]),
    )
    expect(button(/^A /)).toBeTruthy()

    // Longer: what no longer matches goes at once, the rest stays.
    await user.type(input(), "s")
    expect(button(/^B /)).toBeTruthy()
    expect(screen.queryByRole("button", { name: /^A / })).toBeNull()

    // Another query altogether: nothing old is shown for it.
    await user.clear(input())
    await user.type(input(), "garden")
    expect(screen.queryByRole("button", { name: /^B / })).toBeNull()
    expect(screen.getByText("Searching…")).toBeTruthy()

    // A late answer to the earlier query changes nothing.
    await act(async () =>
      answers.get("miles")?.resolve([hit("B.typ", "smiles")]),
    )
    expect(screen.queryByRole("button", { name: /^B / })).toBeNull()
  })

  it("moves from the query into the results and back, and opens with Enter", async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn<(path: string) => void>()
    const client = clientWith({
      search: async () => [hit("A.typ", "x"), hit("B.typ", "x")],
    })
    render(<Search client={client} onOpen={onOpen} />)
    await user.type(input(), "x")
    await screen.findByRole("button", { name: /^A / })

    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}")
    const first = { line: 1, query: "x" }
    expect(onOpen).toHaveBeenLastCalledWith("B.typ", first, false)
    await user.keyboard("{ArrowUp}{ArrowUp}")
    expect(document.activeElement).toBe(input())
    await user.keyboard("{Enter}")
    expect(onOpen).toHaveBeenLastCalledWith("A.typ", first)
  })

  it("opens the first result once it arrives when Enter came first", async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn<(path: string) => void>()
    const client = clientWith({ search: async () => [hit("A.typ", "x")] })
    render(<Search client={client} onOpen={onOpen} />)
    await user.type(input(), "x{Enter}")
    await waitFor(() =>
      expect(onOpen).toHaveBeenCalledExactlyOnceWith("A.typ", {
        line: 1,
        query: "x",
      }),
    )
  })

  it("opens a file at the line that was clicked, else at its first match", async () => {
    const user = userEvent.setup()
    const onOpen = vi.fn<(path: string) => void>()
    const client = clientWith({
      search: async () => [
        {
          path: "A.typ",
          matches: [
            { line: 3, context: "one word" },
            { line: 8, context: "another word" },
          ],
        },
      ],
    })
    render(<Search client={client} query="word" onOpen={onOpen} />)
    await user.click(await screen.findByText("Line 8"))
    expect(onOpen).toHaveBeenLastCalledWith(
      "A.typ",
      { line: 8, query: "word" },
      false,
    )
    await user.click(screen.getByText("A"))
    expect(onOpen).toHaveBeenLastCalledWith(
      "A.typ",
      { line: 3, query: "word" },
      false,
    )
  })

  it("runs one search at a time, and skips those typed past", async () => {
    vi.useFakeTimers()
    try {
      const searches: { query: string; answer: (r: SearchResult[]) => void }[] =
        []
      const client = clientWith({
        search: (query) => {
          const { promise, resolve } = deferred<SearchResult[]>()
          searches.push({ query, answer: resolve })
          return promise
        },
      })
      render(<Search client={client} />)
      const type = async (query: string) => {
        fireEvent.change(input(), { target: { value: query } })
        await act(() => vi.advanceTimersByTimeAsync(200))
      }
      for (const query of ["w", "wo", "wor", "word"]) await type(query)
      expect(searches.map(({ query }) => query)).toEqual(["w"])

      await act(async () => searches[0].answer([hit("Old.typ", "w")]))
      expect(searches.map(({ query }) => query)).toEqual(["w", "word"])
      expect(screen.queryByRole("button", { name: /Old/ })).toBeNull()
      await act(async () => searches[1].answer([hit("New.typ", "word")]))
      expect(button(/New/)).toBeTruthy()

      // A query that was cleared while it waited is never searched.
      await type("a")
      await type("ab")
      await type("")
      await act(async () => searches[2].answer([]))
      expect(searches).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it("shows a file's first lines and the rest on request", async () => {
    const user = userEvent.setup()
    const lines = Array.from({ length: 8 }, (_, index) => `x ${index + 1}`)
    const client = clientWith({ search: async () => [hit("A.typ", ...lines)] })
    render(<Search client={client} query="x" />)

    const more = await screen.findByRole("button", {
      name: "Show 3 more lines in A",
    })
    expect(screen.queryByText("Line 6")).toBeNull()
    await user.click(more)
    expect(screen.getByText("Line 8")).toBeTruthy()
  })

  it("reports a failed search", async () => {
    const client = clientWith({
      search: async () => {
        throw new Error("disk")
      },
    })
    render(<Search client={client} query="x" />)
    expect((await screen.findByRole("alert")).textContent).toContain("disk")
  })

  it("searches again when the vault changes, and only while it is showing", async () => {
    const search = vi.fn<Client["search"]>(async () => [])
    const client = clientWith({ search })
    const view = render(<Search client={client} query="x" active={false} />)
    view.rerender(<Search client={client} query="x" active />)
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1))
    view.rerender(<Search client={client} query="x" active revision={1} />)
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2))
  })
})

describe("the contents tool", () => {
  const text = "= Top\n\n== Inner\n\n= Last\n"
  const headings = ["Top", "Inner", "Last"].map((name) => ({
    text: name,
    offset: text.lastIndexOf("\n", text.indexOf(name)) + 1,
    label: null,
  }))
  const client = clientWith({
    noteHeadings: async () => headings,
    readNote: async () => text,
  })

  it("marks the heading the caret is under, as it moves", async () => {
    let caret = text.indexOf("Inner")
    render(
      <TocPanel
        client={client}
        path="Note.typ"
        active
        getCaret={() => caret}
        onJump={nothing}
      />,
    )
    await screen.findByText("3 headings")
    await waitFor(() =>
      expect(button("Inner").getAttribute("aria-current")).toBe("location"),
    )
    caret = text.length
    fireEvent(document, new Event("selectionchange"))
    await waitFor(() =>
      expect(button("Last").getAttribute("aria-current")).toBe("location"),
    )
    expect(button("Inner").getAttribute("aria-current")).toBeNull()
  })

  it("never shows one note's headings as another's, and reads again after a save", async () => {
    const later = deferred<typeof headings>()
    const noteHeadings = vi.fn<Client["noteHeadings"]>((path) =>
      path === "Note.typ" ? Promise.resolve(headings) : later.promise,
    )
    const toc = (path: string, revision: number) => (
      <TocPanel
        client={{ ...client, noteHeadings }}
        path={path}
        active
        revision={revision}
        onJump={nothing}
      />
    )
    const view = render(toc("Note.typ", 0))
    await screen.findByRole("button", { name: "Top" })
    view.rerender(toc("Note.typ", 1))
    await waitFor(() => expect(noteHeadings).toHaveBeenCalledTimes(2))
    expect(button("Top")).toBeTruthy()

    view.rerender(toc("Other.typ", 1))
    expect(screen.queryByRole("button", { name: "Top" })).toBeNull()
    expect(screen.getByText("Reading…")).toBeTruthy()
  })
})

describe("the backlinks tool", () => {
  it("names the focused note, counts each kind and tells same names apart", async () => {
    render(
      <BacklinksPanel
        client={clientWith({
          backlinks: async () => ["A/Plan.typ", "B/Plan.typ"],
          sheetBacklinks: async () => [],
          unreadSpreadsheets: async () => [],
          unreadable: async () => [],
          usedBy: async () => [],
        })}
        path="Work/Ideas.typ"
        active
        onOpen={nothing}
        onOpenPlace={nothing}
      />,
    )
    const list = await screen.findByRole("list", { name: "Links here" })
    expect(within(list).getAllByRole("button")).toHaveLength(2)
    expect(within(list).getByRole("button", { name: "Plan B" })).toBeTruthy()
    expect(screen.getByText("Ideas")).toBeTruthy()
    expect(screen.getByText("No notes use this note.")).toBeTruthy()
  })
})

describe("the backlinks tool, for a sheet with links in every row", () => {
  it("opens a cell by its sheet range, and says how many it leaves out", async () => {
    const opened: [string, string, boolean][] = []
    render(
      <BacklinksPanel
        client={clientWith({
          backlinks: async () => [],
          sheetBacklinks: async () =>
            Array.from({ length: 1000 }, (_, row) => ({
              path: "Money/Costs.xlsx",
              sheet: "It's",
              cell: `B${row + 1}`,
            })),
          usedBy: async () => [],
        })}
        path="Ideas.typ"
        active
        onOpen={nothing}
        onOpenPlace={(...place) => opened.push(place)}
      />,
    )
    const list = await screen.findByRole("list", { name: "Links here" })
    expect(within(list).getAllByRole("button")).toHaveLength(200)
    expect(screen.getByText("1000")).toBeTruthy()
    expect(screen.getByText("And 800 more cells")).toBeTruthy()
    fireEvent.click(
      within(list).getByRole("button", { name: "Costs.xlsx It's B2" }),
    )
    expect(opened).toEqual([["Money/Costs.xlsx", "'It''s'!B2", false]])
  })
})

describe("the bookmarks tool", () => {
  it("says there are none only once it has looked", async () => {
    const tree = deferred<TreeNode>()
    render(
      <BookmarksPanel
        client={clientWith({ tree: () => tree.promise })}
        vault={{ kind: "desktop", path: "/vault" } as unknown as VaultRef}
        onOpen={nothing}
      />,
    )
    expect(screen.queryByText("No bookmarks.")).toBeNull()
    await act(async () =>
      tree.resolve({ name: "", path: "", kind: "folder", children: [] }),
    )
    expect(screen.getByText("No bookmarks.")).toBeTruthy()
  })
})
