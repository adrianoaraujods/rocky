import { ClientError } from "@rocky/client"
import { expect, it } from "vitest"

import { frameFile } from "./frame-file.ts"

const bytes = (text: string) => new TextEncoder().encode(text)

/** A page with `Plan.board` open, over a file in memory. */
async function openPage() {
  const vault = { text: "one", answers: true }
  const client = {
    readFile: async () => bytes(vault.text),
    readPluginFile: async () => null,
    async writeFile(_path: string, text: string) {
      vault.text = text
      if (!vault.answers) throw new ClientError("Unreachable", "no answer")
    },
    writeFileBytes: async () => {},
  }
  const file = frameFile("Plan.board")
  const page = file.forPage({ count: 0, path: "Plan.board" }, client)
  await page.readFile("Plan.board")
  return { vault, client, file, page }
}

it("does not take its own save that got no answer for a change", async () => {
  const { vault, client, file, page } = await openPage()
  vault.answers = false
  await expect(page.writeFile("Plan.board", "two")).rejects.toThrow("no answer")
  vault.answers = true

  expect(await file.changedOutside(client)).toBeUndefined()
  await page.writeFile("Plan.board", "three")
  expect(vault.text).toBe("three")
})

it("opens anew when another changed the file after such a save", async () => {
  const { vault, client, file, page } = await openPage()
  vault.answers = false
  await expect(page.writeFile("Plan.board", "two")).rejects.toThrow("no answer")
  vault.text = "theirs"
  expect(await file.changedOutside(client)).toBeTruthy()
})
