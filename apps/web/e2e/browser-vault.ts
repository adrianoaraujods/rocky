/** Helpers for journeys through the browser vault (OPFS) the web app opens. */
import type { Locator, Page } from "@playwright/test"

import { expect } from "./fixtures.ts"

/** Puts files into the browser vault the app opens, as another tool would. */
export async function seedBrowserVault(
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

/** The text of a file in the browser vault, or null when there is none. */
export async function readBrowserVault(
  page: Page,
  path: string,
): Promise<string | null> {
  return page.evaluate(async (wanted) => {
    const opfs = await navigator.storage.getDirectory()
    let folder = await opfs.getDirectoryHandle("vaults")
    folder = await folder.getDirectoryHandle("My vault")
    const parts = wanted.split("/")
    const name = parts.pop() as string
    try {
      for (const part of parts) folder = await folder.getDirectoryHandle(part)
      const file = await folder.getFileHandle(name)
      return await (await file.getFile()).text()
    } catch {
      return null
    }
  }, path)
}

export function sidebar(page: Page): Locator {
  return page.getByRole("navigation", { name: "Vault" })
}

export async function openBrowserVault(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open browser vault" }).click()
  await expect(sidebar(page).getByRole("list").first()).toBeVisible()
}
