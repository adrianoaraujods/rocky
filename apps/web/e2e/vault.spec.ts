import type { Locator, Page } from "@playwright/test"

import { dismissProfileDialog, expandTree } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** Puts files into the browser vault the app opens, as another tool would. */
async function seedBrowserVault(
  page: Page,
  files: Record<string, string>,
): Promise<void> {
  await page.evaluate(async (seeded) => {
    const opfs = await navigator.storage.getDirectory()
    const vaults = await opfs.getDirectoryHandle("vaults", { create: true })
    const vault = await vaults.getDirectoryHandle("My vault", { create: true })
    for (const [path, text] of Object.entries(seeded)) {
      const parts = path.split("/")
      const name = parts.pop() as string
      let folder = vault
      for (const part of parts)
        folder = await folder.getDirectoryHandle(part, { create: true })
      const file = await folder.getFileHandle(name, { create: true })
      const writable = await file.createWritable()
      await writable.write(text)
      await writable.close()
    }
  }, files)
}

function sidebar(page: Page): Locator {
  return page.getByRole("navigation", { name: "Vault" })
}

async function openBrowserVault(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open browser vault" }).click()
  await dismissProfileDialog(page)
  await expect(sidebar(page).getByRole("tree")).toBeVisible()
}

async function openNote(page: Page, name: string): Promise<Locator> {
  await sidebar(page).getByRole("button", { name, exact: true }).click()
  const note = page.getByRole("article", { name, exact: true })
  await expect(
    note.getByRole("figure", { name: "Rendered Typst" }).first(),
  ).toBeVisible({ timeout: 60_000 })
  return note
}

test("open a browser vault, edit a note, and find the edit after a reload", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas\n",
    "Projects/Rocky.typ": "= Rocky\n\nNotes about Rocky.\n",
    "Projects/plan.docx": "%PDF-1.7",
    "drafts/Secret.typ": "= Secret\n",
    ".rocky/settings.json": '{ "ignore": ["drafts"] }',
  })

  await openBrowserVault(page)
  await expandTree(page)

  // The folder tree shows notes by name; non-note files are hidden on the
  // web (issue #78), and ignored folders and .rocky/ stay out.
  const tree = sidebar(page)
  await expect(tree.getByText("Projects", { exact: true })).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Rocky", exact: true }),
  ).toBeVisible()
  await expect(tree.getByText("plan.docx")).toHaveCount(0)
  await expect(tree.getByText("drafts")).toHaveCount(0)
  await expect(tree.getByText(".rocky")).toHaveCount(0)

  const note = await openNote(page, "Rocky")
  await note.getByRole("textbox", { name: "Rocky source" }).focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("Edited in the browser.")
  await expect(page.getByRole("status")).toHaveText("Saved")

  await page.reload()
  await openBrowserVault(page)
  await expandTree(page)
  const reopened = await openNote(page, "Rocky")
  await reopened.getByRole("textbox", { name: "Rocky source" }).focus()
  await page.keyboard.press("ControlOrMeta+End")
  await expect(
    reopened.locator(".cm-line", { hasText: "Edited in the browser." }),
  ).toBeVisible()
})

test("a new browser vault starts with a welcome note", async ({ page }) => {
  await page.goto("/")
  const intro = page.getByRole("heading", { name: "Open a vault to start" })
  await expect(intro).toBeVisible()

  await openBrowserVault(page)
  await expect(intro).toHaveCount(0)

  await openNote(page, "Welcome")
})
