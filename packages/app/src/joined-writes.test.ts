import { describe, expect, it } from "vitest"

import { joinedWrites } from "./joined-writes.ts"

function vault(files: Record<string, string>) {
  const client = {
    readFile: async (path: string) =>
      path in files ? new TextEncoder().encode(files[path]) : null,
    writeFile: async (path: string, text: string) => {
      files[path] = text
    },
    writeFileBytes: async (path: string, written: Uint8Array) => {
      files[path] = new TextDecoder().decode(written)
    },
  }
  return { files, page: joinedWrites(client) }
}

describe("What a plugin's page writes in a file it read", () => {
  it("keeps what was saved in the file since", async () => {
    const { files, page } = vault({ "Plan.md": "First.\n\nLast.\n" })
    await page.readFile("Plan.md")
    files["Plan.md"] = "First.\n\nLast.\nTyped."

    await page.writeFile("Plan.md", "Stamped.\n\nLast.\n")
    expect(files["Plan.md"]).toBe("Stamped.\n\nLast.\nTyped.")

    // The page still has its own text, so the next write keeps it too.
    await page.writeFile("Plan.md", "Stamped twice.\n\nLast.\n")
    expect(files["Plan.md"]).toBe("Stamped twice.\n\nLast.\nTyped.")
  })

  it("is written as it is when nothing else changed the file", async () => {
    const { files, page } = vault({ "Plan.md": "First.\n" })
    await page.readFile("Plan.md")
    await page.writeFile("Plan.md", "Second.\n")
    await page.writeFile("Plan.md", "Third.\n")
    await page.writeFileBytes("Plan.md", new TextEncoder().encode("Fourth.\n"))
    await page.writeFile("Plan.md", "Fifth.\n")
    expect(files["Plan.md"]).toBe("Fifth.\n")
  })

  it("replaces a file the page never read, or that is gone", async () => {
    const { files, page } = vault({ "New.md": "Old.\n", "Gone.md": "Old.\n" })
    await page.writeFile("New.md", "New.\n")
    await page.readFile("Gone.md")
    delete files["Gone.md"]
    await page.writeFile("Gone.md", "New.\n")
    expect(files).toEqual({ "New.md": "New.\n", "Gone.md": "New.\n" })
  })

  it("does one thing at a time, in the order asked", async () => {
    const { files, page } = vault({ "Plan.md": "First.\n" })
    await Promise.all([
      page.readFile("Plan.md"),
      page.writeFile("Plan.md", "Second.\n"),
      page.writeFile("Plan.md", "Third.\n"),
    ])
    expect(files["Plan.md"]).toBe("Third.\n")
  })
})
