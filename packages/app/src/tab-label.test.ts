import { describe, expect, it } from "vitest"

import { newExtraToolTab, permanentToolTab, type Tab } from "./layout.ts"
import { tabDetails, tabHint } from "./tab-label.ts"

function note(path: string): Tab {
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.typ$/, "")
  return {
    id: path,
    content: { type: "note", note: { path, name, text: "" } },
  }
}

function file(path: string, outside = false): Tab {
  const name = path.slice(path.lastIndexOf("/") + 1)
  return {
    id: path,
    content: {
      type: "plugin-file",
      pluginId: "code",
      documentType: "code",
      file: { path, name, ...(outside ? { outside } : {}) },
    },
  }
}

describe("tabDetails", () => {
  it("leaves out files whose title is theirs alone", () => {
    expect(tabDetails([note("Work/Ideas.typ"), note("Plan.typ")]).size).toBe(0)
    // The extension already tells these apart.
    expect(tabDetails([note("Ideas.typ"), file("Ideas.md")]).size).toBe(0)
  })

  it("tells files with one name apart by their folder", () => {
    expect([
      ...tabDetails([note("Work/Ideas.typ"), note("Home/Ideas.typ")]).values(),
    ]).toEqual(["Work", "Home"])
  })

  it("names the vault root, which has no folder", () => {
    expect([
      ...tabDetails([note("Ideas.typ"), note("Work/Ideas.typ")]).values(),
    ]).toEqual(["vault root", "Work"])
  })

  it("takes as much of the path as it needs", () => {
    expect([
      ...tabDetails([
        file("a/src/index.ts"),
        file("b/src/index.ts"),
        file("docs/index.ts"),
        file("src/index.ts"),
      ]).values(),
    ]).toEqual(["a/src", "b/src", "docs", "src"])
  })

  it("does not tell two tabs of one file apart", () => {
    const again = { ...note("Work/Ideas.typ"), id: "/2/Work/Ideas.typ" }
    expect(tabDetails([note("Work/Ideas.typ"), again]).size).toBe(0)
    expect([
      ...tabDetails([
        note("Work/Ideas.typ"),
        again,
        note("Home/Ideas.typ"),
      ]).values(),
    ]).toEqual(["Work", "Work", "Home"])
  })

  it("does not confuse tools with files", () => {
    expect(
      tabDetails([permanentToolTab("search"), newExtraToolTab("search")]).size,
    ).toBe(0)
  })
})

describe("tabHint", () => {
  it("gives what the title leaves out", () => {
    expect(tabHint(note("Work/Ideas.typ"))).toBe("Work/Ideas.typ")
    expect(
      tabHint({
        id: "web:1",
        content: { type: "web-page", url: "https://typst.app", title: "Typst" },
      }),
    ).toBe("https://typst.app")
    expect(
      tabHint(
        newExtraToolTab("search", {
          type: "tool",
          toolId: "search",
          permanent: true,
          query: "milestone",
        }),
      ),
    ).toBe("milestone")
    expect(tabHint(permanentToolTab("files"))).toBeUndefined()
  })
})
