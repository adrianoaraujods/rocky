// What is offered after `#` in the links of Markdown notes (#121).
import {
  acceptCompletion,
  completionStatus,
  currentCompletions,
} from "@codemirror/autocomplete"
import { EditorView } from "@codemirror/view"
import type { Heading } from "@rocky/client"
import { afterEach, expect, it, vi } from "vitest"

import {
  type LinkPlaces,
  linkCompletions,
  placesIn,
} from "./markdown-completion.ts"

Range.prototype.getClientRects = () => document.body.getClientRects()

const views: EditorView[] = []
afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
  document.body.replaceChildren()
})

const PLACES: Record<string, Awaited<ReturnType<LinkPlaces>>> = {
  "Costs.xlsx": [
    { name: "Year", place: "Year" },
    { name: "Budget", place: "Budget" },
    { name: "My sheet's", place: "'My sheet''s'" },
    { name: "A|B", place: "'A|B'" },
  ],
  "My costs.xlsx": [{ name: "One (1)", place: "'One (1)'" }],
}

/** Types into a note that has `before` and `after` around the cursor. */
function editor(before: string, after = "") {
  const places = vi.fn<LinkPlaces>(async (target) => PLACES[target] ?? [])
  const view = new EditorView({
    doc: before + after,
    selection: { anchor: before.length },
    extensions: linkCompletions(places),
    parent: document.body,
  })
  views.push(view)
  view.focus()
  return {
    places,
    view,
    type(text: string) {
      for (const insert of text)
        view.dispatch(view.state.replaceSelection(insert), {
          userEvent: "input.type",
        })
    },
    offers: (...labels: string[]) =>
      vi.waitFor(() => {
        expect(completionStatus(view.state)).toBe("active")
        expect(
          currentCompletions(view.state).map(({ label }) => label),
        ).toEqual(labels)
      }),
    offersNothing: async () => {
      await new Promise((done) => setTimeout(done, 200))
      expect(currentCompletions(view.state)).toEqual([])
    },
    // The editor takes no key for the list in its first moments.
    accept: () => vi.waitFor(() => expect(acceptCompletion(view)).toBe(true)),
    text: () => view.state.doc.toString(),
    caret: () => view.state.selection.main.head,
  }
}

it("lists the places in their order, filters them, and completes the name", async () => {
  const note = editor("![[Costs.xlsx", "]]")
  note.type("#")
  await note.offers("Year", "Budget", "My sheet's", "A|B")
  note.type("bud")
  await note.offers("Budget")
  await note.accept()
  expect(note.text()).toBe("![[Costs.xlsx#Budget]]")
  // The cells can follow.
  note.type("!A1")
  expect(note.text()).toBe("![[Costs.xlsx#Budget!A1]]")
})

it("quotes a name that needs it, whether or not its quote was typed", async () => {
  for (const typed of ["#my", "#'my"]) {
    const note = editor("[[Costs.xlsx")
    note.type(typed)
    await note.offers("My sheet's")
    await note.accept()
    expect(note.text()).toBe("[[Costs.xlsx#'My sheet''s'")
  }
})

it("writes a Markdown link's destination as one", async () => {
  const note = editor("![](My%20costs.xlsx", ")")
  note.type("#o")
  await note.offers("One (1)")
  await note.accept()
  expect(note.text()).toBe("![](My%20costs.xlsx#'One%20%281%29')")
})

it("turns a wikilink into a Markdown link for a name that it cannot have", async () => {
  for (const [before, after, result] of [
    ["![[Costs.xlsx", "]] x", "![](Costs.xlsx#'A%7CB') x"],
    ["[[Costs.xlsx", "|the costs]] x", "[the costs](Costs.xlsx#'A%7CB') x"],
    ["[[Costs.xlsx", "", "[Costs.xlsx](Costs.xlsx#'A%7CB')"],
  ] as const) {
    const note = editor(before, after)
    note.type("#a")
    await note.offers("A|B")
    await note.accept()
    expect(note.text()).toBe(result)
    expect(note.caret()).toBe(result.indexOf(")"))
  }
})

it("puts a name in place of the old one, and keeps the cells after it", async () => {
  for (const [before, after, typed, pick, result] of [
    [
      "![[Costs.xlsx",
      "!A1:C3]]",
      "#bud",
      "Budget",
      "![[Costs.xlsx#Budget!A1:C3]]",
    ],
    [
      "[[Costs.xlsx#Bud",
      "get|x]] y",
      "g",
      "Budget",
      "[[Costs.xlsx#Budget|x]] y",
    ],
    ["![[Costs.xlsx", "!A1:C3]]", "#a", "A|B", "![](Costs.xlsx#'A%7CB'!A1:C3)"],
    ["![](Costs.xlsx", "Old!B2)", "#yea", "Year", "![](Costs.xlsx#Year!B2)"],
    ["[[Costs.xlsx", " and more", "#yea", "Year", "[[Costs.xlsx#Year and more"],
  ] as const) {
    const note = editor(before, after)
    note.type(typed)
    await note.offers(pick)
    await note.accept()
    expect(note.text()).toBe(result)
  }
})

it("writes in the right place when the note changed before it", async () => {
  const note = editor("[[Costs.xlsx", "]]")
  note.type("#'my")
  await note.offers("My sheet's")
  note.view.dispatch({ changes: { from: 0, insert: "From another window\n" } })
  await note.accept()
  expect(note.text()).toBe("From another window\n[[Costs.xlsx#'My sheet''s']]")
})

it("ends the list with the link", async () => {
  const note = editor("![](My%20costs.xlsx")
  note.type("#One")
  await note.offers("One (1)")
  note.type(")")
  await note.offersNothing()
  expect(note.text()).toBe("![](My%20costs.xlsx#One)")
})

it("asks for nothing outside a link into the vault", async () => {
  for (const before of [
    "Costs.xlsx",
    "[[Costs.xlsx]] ",
    "[[Costs.xlsx|name",
    "[a](https://example.com/",
  ]) {
    const note = editor(before)
    note.type("#b")
    await note.offersNothing()
    expect(note.places).not.toHaveBeenCalled()
  }
})

it("lists the headings of a note, its own when no name is written", async () => {
  const headings = {
    "Ideas.md": [
      { text: "Big | plan [1]", label: null },
      { text: "Later", label: "later-id" },
    ],
    "Paper.typ": [{ text: "C# | basics", label: null }],
    "Uses.md": [{ text: "Here", label: null }],
  }
  const client = {
    resolveLink: async (_from: string, target: string) =>
      target === "Ideas" || target === "Paper"
        ? {
            status: "resolved" as const,
            path: target === "Ideas" ? "Ideas.md" : "Paper.typ",
            heading: null,
          }
        : { status: "missing" as const, heading: null },
    noteHeadings: async (path: string) =>
      headings[path as keyof typeof headings] as Heading[],
    readFile: async () => null,
  }
  const of = (target: string) => placesIn(client, "Uses.md", target, undefined)
  expect(await of("Paper")).toEqual([
    { name: "C# | basics", place: "C# | basics" },
  ])
  // A link finds a heading of Markdown without its punctuation, some of which it cannot have.
  expect(await of("Ideas")).toEqual([
    { name: "Big | plan [1]", place: "Big plan 1" },
    { name: "later-id", place: "later-id" },
  ])
  expect(await of("")).toEqual([{ name: "Here", place: "Here" }])
  expect(await of("Gone")).toEqual([])
})
