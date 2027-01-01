import type { TreeNode } from "@rocky/client"
import { describe, expect, it } from "vitest"

import {
  carriedFiles,
  dragScrollStep,
  dropFolder,
  dropVerdict,
  folderShowing,
  movedIds,
  rowShowing,
  treeMove,
  rowsOf,
  treeLines,
  typeAhead,
} from "./tree-rows.ts"

const note = (path: string, extra: Partial<TreeNode> = {}): TreeNode => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind: "note",
  children: [],
  ...extra,
})
const folder = (path: string, children: TreeNode[]): TreeNode => ({
  ...note(path),
  kind: "folder",
  folderNote: `${path}/${path}.typ`,
  children,
})

const shared = { clone: true, cloneParent: "Plain" }
const nodes = [
  folder("Archive", []),
  folder("Work", [
    folder("Work/Clients", [note("Work/Clients/Acme.typ")]),
    note("Work/Ideas.typ"),
  ]),
  folder("Plain", [note("Work/Ideas.typ", shared)]),
  note("photo.png", { kind: "file" }),
]
const rows = (opened?: string[]) =>
  rowsOf(
    treeLines(
      { children: nodes },
      {
        root: "",
        opened: opened ? new Map(opened.map((id) => [id, true])) : "all",
        visible: (node) => node.kind !== "file",
      },
    ),
  )
const ids = (opened?: string[]) => rows(opened).map((row) => row.id)

describe("treeRows", () => {
  it("lists what is visible in order, with clones apart from their home", () => {
    expect(ids()).toEqual([
      "Archive",
      "Work",
      "Work/Clients",
      "Work/Clients/Acme.typ",
      "Work/Ideas.typ",
      "Plain",
      "Plain>Work/Ideas.typ",
    ])
  })

  it("leaves out what a closed row holds", () => {
    expect(ids([])).toEqual(["Archive", "Work", "Plain"])
    // An open row in a closed one stays out of sight.
    expect(ids(["Work/Clients"])).toEqual(["Archive", "Work", "Plain"])
    expect(ids(["Work"])).toEqual([
      "Archive",
      "Work",
      "Work/Clients",
      "Work/Ideas.typ",
      "Plain",
    ])
  })

  it("gives each row its depth and its place among visible siblings", () => {
    const [archive, , , acme] = rows()
    expect(archive).toMatchObject({ level: 1, position: 1, siblings: 3 })
    expect(acme).toMatchObject({ level: 3, position: 1, siblings: 1 })
    expect(acme.expandable).toBe(false)
    expect(archive.expandable).toBe(true)
  })

  it("lists a clone in the folder that shows it", () => {
    expect(rows().at(-1)?.folder).toBe("Plain")
  })
})

describe("rowShowing", () => {
  it("finds a row, a folder by its note, or the closest open folder", () => {
    expect(rowShowing(rows(), "Work/Ideas.typ")?.id).toBe("Work/Ideas.typ")
    expect(rowShowing(rows(), "Archive/Archive.typ")?.id).toBe("Archive")
    expect(rowShowing(rows([]), "Work/Clients/Acme.typ")?.id).toBe("Work")
    expect(rowShowing(rows(), "Gone.typ")).toBeUndefined()
  })
})

const move = (id: string, key: string, opened?: string[]) =>
  treeMove(rows(opened), id, key)

describe("treeMove", () => {
  it("moves up, down and to the ends, stopping there", () => {
    expect(move("Work", "ArrowDown")).toEqual({
      type: "focus",
      id: "Work/Clients",
    })
    expect(move("Work", "ArrowUp")).toEqual({ type: "focus", id: "Archive" })
    expect(move("Archive", "ArrowUp")).toBeUndefined()
    expect(move("Work", "Home")).toEqual({ type: "focus", id: "Archive" })
    expect(move("Work", "End")).toEqual({
      type: "focus",
      id: "Plain>Work/Ideas.typ",
    })
  })

  it("opens with Right, then goes to the first child", () => {
    expect(move("Work", "ArrowRight", [])).toEqual({
      type: "open",
      id: "Work",
    })
    expect(move("Work", "ArrowRight")).toEqual({
      type: "focus",
      id: "Work/Clients",
    })
    expect(move("Archive", "ArrowRight")).toBeUndefined()
    expect(move("Work/Ideas.typ", "ArrowRight")).toBeUndefined()
  })

  it("closes with Left, then goes to the parent", () => {
    expect(move("Work/Clients", "ArrowLeft")).toEqual({
      type: "close",
      id: "Work/Clients",
    })
    expect(move("Work/Clients", "ArrowLeft", ["Work"])).toEqual({
      type: "focus",
      id: "Work",
    })
    expect(move("Work/Ideas.typ", "ArrowLeft")).toEqual({
      type: "focus",
      id: "Work",
    })
  })
})

describe("a folder's settings", () => {
  const set = [
    { ...folder("Archive", [note("Archive/Old.typ")]), open: true },
    { ...folder("Work", [note("Work/Ideas.typ")]), title: "Business" },
  ]
  const shown = (opened: [string, boolean][]) =>
    rowsOf(
      treeLines(
        { children: set },
        { root: "", opened: new Map(opened), visible: () => true },
      ),
    )

  it("open it until the user opens or closes it", () => {
    expect(shown([]).map((row) => row.id)).toEqual([
      "Archive",
      "Archive/Old.typ",
      "Work",
    ])
    expect(shown([["Archive", false]]).map((row) => row.id)).toEqual([
      "Archive",
      "Work",
    ])
  })

  it("let it be found by its title and by its name", () => {
    expect(typeAhead(shown([]), "Archive", "bus")?.id).toBe("Work")
    expect(typeAhead(shown([]), "Archive", "wor")?.id).toBe("Work")
  })
})

describe("the order and the extras of a folder", () => {
  const top = {
    extras: [
      { at: 0, separator: "First" },
      { at: 1, link: "https://www.example.com/" },
      { at: 3, separator: "" },
    ],
    children: [
      note("b.typ", { showAs: "Bee" }),
      {
        ...folder("In", [note("In/x.typ"), note("In/.y.typ")]),
        inline: true,
        extras: [{ at: 1, separator: "Inside" }],
      },
      note("a.typ"),
    ],
  }
  const lines = (visible: (node: TreeNode) => boolean = () => true) =>
    treeLines(top, { root: "", opened: new Map(), visible })
  const shown = lines().map((line) =>
    "separator" in line ? `-${line.separator}` : (line.node?.path ?? line.id),
  )

  it("shows what is in a folder in its place, its note too", () => {
    expect(shown).toEqual([
      "-First",
      "b.typ",
      ">extra 1",
      "In/In.typ",
      "In/x.typ",
      "-Inside",
      "In/.y.typ",
      "a.typ",
      "-",
    ])
    // Files dropped or made there go in that folder.
    expect(rowsOf(lines()).map(dropFolder)).toEqual([
      "",
      "",
      "In",
      "In",
      "In",
      "",
    ])
    expect(folderShowing(rowsOf(lines()), "In", "")).toBe("")
  })

  it("counts the items and not the separators, which the keys skip", () => {
    const listed = rowsOf(lines())
    expect(listed.map(({ position }) => position)).toEqual([1, 2, 3, 4, 5, 6])
    expect(listed.every(({ siblings }) => siblings === 6)).toBe(true)
    expect(treeMove(listed, "In/x.typ", "ArrowDown")).toEqual({
      type: "focus",
      id: "In/.y.typ",
    })
    expect(treeMove(listed, "b.typ", "Home")).toBeUndefined()
  })

  it("keeps the separators in their place beside what is not visible", () => {
    expect(
      lines(({ path }) => path !== "b.typ" && path !== "In").map((line) =>
        "separator" in line ? line.separator : line.id,
      ),
    ).toEqual(["First", ">extra 1", "a.typ", ""])
  })

  it("lets items be found by the name they are shown with", () => {
    const listed = rowsOf(lines())
    expect(typeAhead(listed, "b.typ", "exa")?.link?.link).toBe(
      "https://www.example.com/",
    )
    expect(typeAhead(listed, "a.typ", "bee")?.id).toBe("b.typ")
  })
})

describe("typeAhead", () => {
  it("moves on for one letter and wraps around", () => {
    expect(typeAhead(rows(), "Archive", "a")?.id).toBe("Work/Clients/Acme.typ")
    expect(typeAhead(rows(), "Work/Clients/Acme.typ", "aa")?.id).toBe("Archive")
  })

  it("narrows down as more letters come", () => {
    expect(typeAhead(rows(), "Archive", "arc")?.id).toBe("Archive")
    expect(typeAhead(rows(), "Archive", "pl")?.id).toBe("Plain")
    expect(typeAhead(rows(), "Archive", "zz")).toBeUndefined()
  })
})

describe("dropping", () => {
  it("refuses the entry itself, what it holds and the folder it is in", () => {
    expect(dropVerdict("Work", "Work")).toBe("itself")
    expect(dropVerdict("Work", "Work/Clients")).toBe("itself")
    expect(dropVerdict("Work/Ideas.typ", "Work")).toBe("current")
    expect(dropVerdict("Plain.typ", "")).toBe("current")
  })

  it("allows any other folder, also one whose name starts the same", () => {
    expect(dropVerdict("Work", "Workshop")).toBe("move")
    expect(dropVerdict("Work/Ideas.typ", "")).toBe("move")
    expect(dropVerdict("Work/Ideas.typ", "Work/Clients")).toBe("move")
  })

  it("goes to the folder under the pointer, or the one a file is in", () => {
    const folders = Object.fromEntries(
      rows().map((row) => [row.id, dropFolder(row)]),
    )
    expect(folders["Work/Clients"]).toBe("Work/Clients")
    expect(folders["Work/Clients/Acme.typ"]).toBe("Work/Clients")
    expect(folders["Plain"]).toBe("Plain")
    expect(folders["Plain>Work/Ideas.typ"]).toBe("Plain")
  })
})

describe("dragScrollStep", () => {
  it("scrolls only near the ends, faster closer to them", () => {
    expect(dragScrollStep(200, 0, 400)).toBe(0)
    expect(dragScrollStep(30, 0, 400)).toBeLessThan(0)
    expect(dragScrollStep(2, 0, 400)).toBeLessThan(dragScrollStep(30, 0, 400))
    expect(dragScrollStep(398, 0, 400)).toBeGreaterThan(0)
  })

  it("keeps a middle that does not scroll in a short list", () => {
    expect(dragScrollStep(30, 0, 60)).toBe(0)
    expect(dragScrollStep(0, 0, 0)).toBe(0)
  })
})

describe("movedIds", () => {
  it("keeps folders open through a rename or move", () => {
    const opened = new Map([
      ["Work", true],
      ["Work/Clients", false],
      ["Workshop", true],
    ])
    expect([...movedIds(opened, "Work", "Jobs")]).toEqual([
      ["Jobs", true],
      ["Jobs/Clients", false],
      ["Workshop", true],
    ])
  })
})

describe("carriedFiles", () => {
  it("is the file, a folder's note, or the files directly in the folder", () => {
    expect(carriedFiles(note("photo.png", { kind: "file" }))).toEqual([
      "photo.png",
    ])
    const work = folder("Work", [
      folder("Work/Clients", [note("Work/Clients/Acme.typ")]),
      note("Work/Ideas.typ"),
      note("Plain.typ", shared),
    ])
    expect(carriedFiles(work)).toEqual(["Work/Work.typ"])
    delete work.folderNote
    expect(carriedFiles(work)).toEqual(["Work/Ideas.typ"])
  })
})

const plain = (path: string, children: TreeNode[], extra = {}): TreeNode => ({
  ...note(path),
  kind: "folder",
  children,
  ...extra,
})
const clone = (path: string, cloneParent: string, extra = {}): TreeNode =>
  plain(path, [], { clone: true, cloneParent, ...extra })

function linesOf(
  top: TreeNode[],
  opened: "all" | string[] = "all",
  visible = (node: TreeNode) => node.path !== "",
) {
  const find = (among: TreeNode[], path: string): TreeNode | undefined => {
    for (const node of among) {
      if (node.clone) continue
      const found = node.path === path ? node : find(node.children, path)
      if (found) return found
    }
    return undefined
  }
  return rowsOf(
    treeLines(
      { children: top },
      {
        root: "",
        opened:
          opened === "all" ? opened : new Map(opened.map((id) => [id, true])),
        visible,
        home: (path) => find(top, path),
      },
    ),
  )
}

const idsOf = (...args: Parameters<typeof linesOf>) =>
  linesOf(...args).map(({ id }) => id)

describe("a folder's clones", () => {
  it("lists what its home has, each row apart from the one there", () => {
    const top = [
      plain("A", [plain("A/In", [note("A/In/x.typ")])]),
      plain("P", [clone("A", "P")]),
    ]
    expect(idsOf(top)).toEqual([
      "A",
      "A/In",
      "A/In/x.typ",
      "P",
      "P>A",
      "P>A>A/In",
      "P>A>A/In>A/In/x.typ",
    ])
    expect(idsOf(top, ["P", "P>A"])).toEqual(["A", "P", "P>A", "P>A>A/In"])
    // A file dropped there goes to the real folder.
    expect(linesOf(top).slice(-3).map(dropFolder)).toEqual([
      "A",
      "A/In",
      "A/In",
    ])
    expect(rowShowing(linesOf(top), "A/In/x.typ")?.id).toBe("A/In/x.typ")
  })

  it("stops where folders made by hand show each other", () => {
    const top = [
      plain("A", [plain("A/In", [clone("B", "A/In")])]),
      plain("B", [clone("A", "B")]),
    ]
    expect(idsOf(top)).toEqual(["A", "A/In", "A/In>B", "B", "B>A", "B>A>A/In"])
    const inline = [
      plain("A", [clone("B", "A", { inline: true }), note("A/a.typ")]),
      plain("B", [clone("A", "B", { inline: true }), note("B/b.typ")]),
    ]
    expect(idsOf(inline)).toEqual([
      "A",
      "A>B>B/b.typ",
      "A/a.typ",
      "B",
      "B>A>A/a.typ",
      "B/b.typ",
    ])
  })

  it("shows a bounded part of folders that all show the ones after them", () => {
    const names = Array.from({ length: 40 }, (_, at) => `F${at}`)
    const top = names.map((name, at) =>
      plain(
        name,
        names.slice(at + 1).map((other) => clone(other, name)),
      ),
    )
    const all = linesOf(top)
    expect(all.length).toBeLessThan(25_000)
    expect(all.some((row) => row.node && row.cutShort)).toBe(true)
    const inline = names.map((name, at) =>
      plain(
        name,
        names
          .slice(at + 1)
          .map((other) => clone(other, name, { inline: true })),
      ),
    )
    expect(linesOf(inline).length).toBeLessThan(100_000)
    // Nothing in them is shown, which is found out without going over all.
    linesOf(inline, [], (node) => node.kind === "folder")
  })

  it("keeps rows open in a clone as its folder is renamed", () => {
    const opened = new Map([
      ["P>A", true],
      ["P>A>A/In", true],
    ])
    expect([...movedIds(opened, "A", "B").keys()]).toEqual(["P>B", "P>B>B/In"])
  })
})
