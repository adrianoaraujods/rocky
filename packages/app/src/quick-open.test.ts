import { describe, expect, it } from "vitest"

import { loadQuickOpenNotes } from "./quick-open.tsx"

describe("loadQuickOpenNotes", () => {
  it("names every note the vault lists", async () => {
    const client = {
      listNotes: async () => [
        {
          path: "Ideas.typ",
          title: "Project Ideas",
          aliases: ["Brainstorm", "Spark"],
        },
        { path: "Work/Work.typ", title: null, aliases: [] },
      ],
    }

    await expect(loadQuickOpenNotes(client)).resolves.toEqual([
      {
        path: "Ideas.typ",
        name: "Ideas",
        title: "Project Ideas",
        aliases: ["Brainstorm", "Spark"],
      },
      { path: "Work/Work.typ", name: "Work", title: null, aliases: [] },
    ])
  })
})
