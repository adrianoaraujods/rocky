import type { Client, NoteProperties, TreeNode } from "@rocky/client"
import { describe, expect, it } from "vitest"

import { loadQuickOpenNotes } from "./quick-open.tsx"

const tree: TreeNode = {
  name: "",
  path: "",
  kind: "folder",
  children: [
    { name: "Ideas.typ", path: "Ideas.typ", kind: "note", children: [] },
    { name: "photo.png", path: "photo.png", kind: "file", children: [] },
    {
      name: "Work",
      path: "Work",
      kind: "folder",
      folderNote: "Work/Work.typ",
      children: [],
    },
  ],
}

const texts: Record<string, string> = {
  "Ideas.typ": "ideas",
  "Work/Work.typ": "work",
}

const properties: Record<string, NoteProperties> = {
  ideas: {
    title: "Project Ideas",
    properties: [
      { key: "title", value: "Project Ideas" },
      { key: "aliases", value: ["Brainstorm", 42, "Spark"] },
    ],
    header: null,
    error: null,
  },
  work: { title: null, properties: [], header: null, error: null },
}

function client(): Pick<Client, "tree" | "readNote" | "readProperties"> {
  return {
    tree: async () => tree,
    readNote: async (path) => texts[path],
    readProperties: async (text) => properties[text],
  }
}

describe("loadQuickOpenNotes", () => {
  it("loads every note's name, title and aliases through the client", async () => {
    await expect(loadQuickOpenNotes(client())).resolves.toEqual([
      {
        path: "Ideas.typ",
        name: "Ideas",
        title: "Project Ideas",
        aliases: ["Brainstorm", "Spark"],
      },
      {
        path: "Work/Work.typ",
        name: "Work",
        title: null,
        aliases: [],
      },
    ])
  })

  it("hands over the names before any note is read", async () => {
    const seen: string[] = []
    await loadQuickOpenNotes(
      {
        ...client(),
        readNote: async (path) => {
          seen.push(`read ${path}`)
          return texts[path]
        },
      },
      (notes) => seen.push(`names ${notes.map((note) => note.name).join()}`),
    )
    expect(seen[0]).toBe("names Ideas,Work")
  })
})
