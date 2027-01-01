import type { TreeNode } from "@rocky/client"
import { describe, expect, it } from "vitest"

import { placesFor, showing } from "./clones.ts"

const node = (
  path: string,
  children: TreeNode[] = [],
  extra: Partial<TreeNode> = {},
): TreeNode => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind: path.endsWith(".typ") ? "note" : "folder",
  children,
  ...extra,
})
const clone = (path: string) => node(path, [], { clone: true })

// A/In shows B, and C shows A/n.typ.
const tree = node("", [
  node("A", [node("A/In", [clone("B")]), node("A/n.typ")]),
  node("B", [node("B/Deep")]),
  node("C", [clone("A/n.typ")]),
])
const places = ["", "A", "A/In", "A/n.typ", "B", "B/Deep", "C"]

const offered = (path: string) => places.filter(placesFor(tree, path))

describe("where something can be shown too", () => {
  it("is not inside itself, nor where it is already", () => {
    expect(offered("A")).toEqual(["C"])
    expect(offered("B")).toEqual(["A", "A/n.typ", "C"])
    expect(offered("C")).toEqual(["A", "A/In", "B", "B/Deep"])
    expect(offered("A/n.typ")).toEqual(["", "A/In", "B", "B/Deep"])
  })

  it("knows what shows a folder", () => {
    expect([...showing(tree, "B/Deep")].toSorted()).toEqual([
      "A",
      "A/In",
      "B",
      "B/Deep",
    ])
    expect([...showing(tree, "")]).toEqual([])
  })
})
