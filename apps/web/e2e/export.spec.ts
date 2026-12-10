import { readFileSync } from "node:fs"
import { crc32 } from "node:zlib"

import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/**
 * The stored entries of a zip built by Rocky, by name: the bytes each entry
 * holds, checked against the CRC-32 its local header promises.
 */
function zipEntries(bytes: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  let at = bytes.indexOf("PK\u0003\u0004")
  while (at !== -1) {
    const size = bytes.readUInt32LE(at + 18)
    const nameLength = bytes.readUInt16LE(at + 26)
    const extraLength = bytes.readUInt16LE(at + 28)
    const crc = bytes.readUInt32LE(at + 14)
    const name = bytes.toString("utf8", at + 30, at + 30 + nameLength)
    const start = at + 30 + nameLength + extraLength
    const data = bytes.subarray(start, start + size)
    expect(crc32(data), `the ${name} entry's CRC-32`).toBe(crc)
    entries.set(name, data)
    at = bytes.indexOf("PK\u0003\u0004", start + size)
  }
  return entries
}

test("a browser vault warns that its files live in the browser and exports a zip", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas\n",
    "Projects/Rocky.typ": "= Rocky\n",
    "Projects/plan.pdf": "%PDF-1.7",
    ".rocky/settings.json": '{ "ignore": [] }',
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  // The warning says where the files are and what to do about it.
  await expect(
    tree.getByText(/live inside this browser/),
  ).toBeVisible()

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    tree.getByRole("button", { name: "Export vault" }).click(),
  ])
  expect(download.suggestedFilename()).toBe("My vault.zip")

  // The zip holds the vault's files as they are; the app's own state
  // (.rocky/) is not part of the vault.
  const entries = zipEntries(readFileSync(await download.path()))
  expect(entries.get("Ideas.typ")?.toString()).toBe("= Ideas\n")
  expect(entries.get("Projects/Rocky.typ")?.toString()).toBe("= Rocky\n")
  expect(entries.get("Projects/plan.pdf")?.toString()).toBe("%PDF-1.7")
  expect([...entries.keys()]).not.toContain(".rocky/settings.json")
})