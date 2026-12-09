import type { Locator, Page } from "@playwright/test"

import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const VAULT = "My vault"

/** Puts files into the browser vault the app opens, as another tool would. */
async function seedBrowserVault(
  page: Page,
  files: Record<string, string>,
): Promise<void> {
  await page.evaluate(
    async ({ vaultName, seeded }) => {
      const opfs = await navigator.storage.getDirectory()
      const vaults = await opfs.getDirectoryHandle("vaults", { create: true })
      const vault = await vaults.getDirectoryHandle(vaultName, {
        create: true,
      })
      for (const [name, text] of Object.entries(seeded)) {
        const file = await vault.getFileHandle(name, { create: true })
        const writable = await file.createWritable()
        await writable.write(text)
        await writable.close()
      }
    },
    { vaultName: VAULT, seeded: files },
  )
}

/** The text of a file in the browser vault, as another tool would read it. */
async function readBrowserVault(page: Page, name: string): Promise<string> {
  return page.evaluate(
    async ({ vaultName, file }) => {
      const opfs = await navigator.storage.getDirectory()
      const vaults = await opfs.getDirectoryHandle("vaults")
      const vault = await vaults.getDirectoryHandle(vaultName)
      const handle = await vault.getFileHandle(file)
      return (await handle.getFile()).text()
    },
    { vaultName: VAULT, file: name },
  )
}

async function openNote(
  page: Page,
  name: string,
  title = name,
): Promise<Locator> {
  await page.getByRole("button", { name: "Open browser vault" }).click()
  await page
    .getByRole("navigation", { name: "Vault" })
    .getByRole("button", { name, exact: true })
    .click()
  const note = page.getByRole("article", { name: title, exact: true })
  await expect(
    note.getByRole("figure", { name: "Rendered Typst" }).first(),
  ).toBeVisible({ timeout: 60_000 })
  return note
}

test("a note's properties show in a panel and edits are written back as YAML", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Tips.typ":
      "/*---\ntitle: C# tips\ntags: [work]\nstatus: draft\n---*/\n= Tips\n\nUse `var`.\n",
  })

  // The title property is the note's display title.
  const note = await openNote(page, "Tips", "C# tips")
  await expect(note.getByRole("heading", { name: "C# tips" })).toBeVisible()

  // The panel shows the properties; the editor does not show the header.
  // (Found from the page: renaming the note renames its article.)
  const panel = page.getByRole("region", { name: "Properties" })
  await expect(panel.getByRole("textbox", { name: "title" })).toHaveValue(
    "C# tips",
  )
  await expect(panel.getByRole("textbox", { name: "tags" })).toHaveValue("work")
  await expect(panel.getByRole("textbox", { name: "status" })).toHaveValue(
    "draft",
  )
  await expect(note.locator(".cm-content")).not.toContainText("/*---")
  await expect(note.locator(".cm-content")).not.toContainText("status")

  // Edits go back into the header.
  const title = panel.getByRole("textbox", { name: "title" })
  await title.fill("C# tips & tricks")
  await title.press("Enter")
  const tags = panel.getByRole("textbox", { name: "tags" })
  await tags.fill("work, dotnet")
  await tags.press("Enter")
  await panel.getByRole("button", { name: "Remove status" }).click()
  await panel.getByRole("textbox", { name: "New property name" }).fill("rating")
  await panel.getByRole("textbox", { name: "New property value" }).fill("5")
  await panel.getByRole("button", { name: "Add property" }).click()

  await expect(
    page.getByRole("article", { name: "C# tips & tricks", exact: true }),
  ).toBeVisible()
  await expect(page.getByRole("status")).toHaveText("Saved")
  expect(await readBrowserVault(page, "Tips.typ")).toBe(
    "/*---\ntitle: C# tips & tricks\ntags:\n- work\n- dotnet\nrating: 5\n---*/\n= Tips\n\nUse `var`.\n",
  )

  // After a reload the panel reads the saved header.
  await page.reload()
  const reopened = await openNote(page, "Tips", "C# tips & tricks")
  await expect(
    reopened
      .getByRole("region", { name: "Properties" })
      .getByRole("textbox", { name: "rating" }),
  ).toHaveValue("5")
})

test("invalid properties are reported and the note still renders", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Broken.typ": "/*---\ntags: [work\n---*/\n= Broken\n\nStill renders.\n",
  })

  const note = await openNote(page, "Broken")

  await expect(
    note.getByRole("figure", { name: "Rendered Typst" }).first(),
  ).toBeVisible()
  const panel = note.getByRole("region", { name: "Properties" })
  await expect(panel.getByRole("alert")).toContainText("unclosed bracket")

  // In source view the header is shown, with the problem as a diagnostic.
  await note.getByRole("button", { name: "Source", exact: true }).click()
  await expect(note.locator(".cm-content")).toContainText("tags: [work")
  await expect(note.locator(".cm-lint-marker-error")).toBeVisible()
})
