// The tree the page keeps, brought up to date with the folders that changed.

import { expect, it } from "vitest"

import { changed, type TreeChanges, treeReader } from "./tree.ts"
import type { TreeNode } from "./types.ts"

/** A node with `children`; those with some, or a path ending in "/", are folders. */
function node(path: string, ...children: TreeNode[]): TreeNode {
  const isFolder = !path || path.endsWith("/")
  const own = path.replace(/\/$/, "")
  return {
    name: own.slice(own.lastIndexOf("/") + 1),
    path: own,
    kind: isFolder ? "folder" : "file",
    children,
  }
}

const tree = node(
  "",
  node("a/", node("a/b/", node("a/b/x.js")), node("a/y.js")),
  node("c/", node("c/z.js")),
)

it("changes the folders that were sent, and keeps the others as they are", () => {
  const next = changed(tree, [
    node("a/b/", node("a/b/new/"), node("a/b/x.js")),
    node("a/b/new/", node("a/b/new/n.js")),
  ])

  expect(next).toEqual(
    node(
      "",
      node(
        "a/",
        node("a/b/", node("a/b/new/", node("a/b/new/n.js")), node("a/b/x.js")),
        node("a/y.js"),
      ),
      node("c/", node("c/z.js")),
    ),
  )
  expect(next?.children[1]).toBe(tree.children[1])
  expect(changed(tree, [])).toBe(tree)
})

it("keeps what is in a folder when only the one around it was sent", () => {
  const withNote = { ...node("a/"), folderNote: "a/a.typ" }
  const next = changed(tree, [node("", withNote)])

  expect(next?.children).toEqual([
    { ...tree.children[0], folderNote: "a/a.typ" },
  ])
  expect(next?.children[0]?.children).toBe(tree.children[0]?.children)
})

it("takes the new icon of a folder's note", () => {
  const withIcon = {
    ...node("a/"),
    folderNote: "a/a.typ",
    folderNoteIcon: "map",
  }
  const next = changed(tree, [node("", withIcon)])
  const without = changed(next as TreeNode, [
    node("", { ...node("a/"), folderNote: "a/a.typ" }),
  ])

  expect(next?.children[0]?.folderNoteIcon).toBe("map")
  expect(without?.children[0]?.folderNoteIcon).toBeUndefined()
})

it("takes the new settings of a folder", () => {
  const known = tree.children[0] as TreeNode
  for (const settings of [
    { title: "Mine" },
    { icon: "map" },
    { open: true },
    { folderNoteChosen: true },
    { showAs: "Mine" },
    { inline: true },
  ]) {
    const next = changed(tree, [node("", { ...node("a/"), ...settings })])
    expect(next?.children[0]).toEqual({ ...known, ...settings })
  }
})

it("has the separators and links of the folder that was sent, and of no other", () => {
  const line = { extras: [{ at: 0, separator: "One" }] }
  const first = changed(tree, [
    { ...node("a/", node("a/b/"), node("a/y.js")), ...line },
  ]) as TreeNode
  expect(first.children[0]?.extras).toEqual(line.extras)

  // Only what is said of it changed, by the folder around it.
  const second = changed(first, [
    node("", { ...node("a/"), title: "Mine" }, node("c/")),
  ]) as TreeNode
  expect(second.children[0]?.extras).toEqual(line.extras)
  const third = changed(second, [node("a/", node("a/y.js"))]) as TreeNode
  expect(third.children[0]?.extras).toBeUndefined()
})

it("asks for what changed since the last time", async () => {
  const asked: (string | undefined)[] = []
  const answers: TreeChanges[] = [
    { revision: "1", whole: tree, folders: [] },
    { revision: "2", folders: [node("c/")] },
    // For a tree with a folder that this one does not have.
    { revision: "3", folders: [node("q/r/")] },
    { revision: "4", whole: node(""), folders: [] },
  ]
  const read = treeReader(async (since) => {
    asked.push(since)
    return answers[asked.length - 1] as TreeChanges
  })

  expect(await read()).toBe(tree)
  expect((await read()).children[1]).toEqual(node("c/"))
  expect(await read()).toEqual(node(""))
  expect(asked).toEqual([undefined, "1", "2", undefined])
})

it("answers all who ask before it does with one tree", async () => {
  const answers: ((changes: TreeChanges) => void)[] = []
  const read = treeReader(
    () => new Promise((resolve) => void answers.push(resolve)),
  )
  const first = read()
  await Promise.resolve()
  await Promise.resolve()
  // Asked while the first is under way, which may miss what they come after.
  const second = read()
  const third = read()
  expect(answers).toHaveLength(1)

  answers[0]?.({ revision: "1", whole: tree, folders: [] })
  await first
  await expect.poll(() => answers.length).toBe(2)
  answers[1]?.({ revision: "2", folders: [node("c/")] })

  expect(await second).toBe(await third)
  expect((await second).children[1]).toEqual(node("c/"))
})

it("goes on after a failure", async () => {
  let fails = true
  const read = treeReader(async () => {
    if (fails) throw new Error("away")
    return { revision: "1", whole: tree, folders: [] }
  })
  await expect(read()).rejects.toThrow("away")
  fails = false
  expect(await read()).toBe(tree)
})

it("puts back what the core leaves out", async () => {
  const read = treeReader(async () => ({
    revision: "1",
    whole: {
      name: "",
      path: "",
      kind: "folder",
      children: [
        {
          name: "a",
          kind: "folder",
          children: [
            {
              name: "Home.md",
              kind: "note",
              children: [
                { name: "Plan.md", path: "Plan.md", kind: "note", clone: true },
              ],
            },
            { name: "y.js" },
          ],
        },
        { name: "Plan.md", kind: "note" },
      ],
    },
    folders: [],
  }))

  const plan: TreeNode = { ...node("Plan.md"), kind: "note" }
  expect(await read()).toEqual(
    node(
      "",
      node(
        "a/",
        { ...node("a/Home.md", { ...plan, clone: true }), kind: "note" },
        node("a/y.js"),
      ),
      plan,
    ),
  )
})

it("keeps a folder and its clone apart as what is in it changes", () => {
  const clone = { ...node("a/"), clone: true, cloneParent: "c" }
  const shown = changed(tree, [node("c/", clone, node("c/z.js"))]) as TreeNode
  expect(shown.children[1]?.children[0]).toEqual(clone)

  const next = changed(shown, [node("a/", node("a/new.js"))])
  expect(next?.children[0]).toEqual(node("a/", node("a/new.js")))
  expect(next?.children[1]?.children[0]).toEqual(clone)
})
