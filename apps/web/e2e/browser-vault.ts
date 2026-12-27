/**
 * Helpers for the vault the app opens in a journey. On the web this is the
 * browser vault (OPFS); the server Playwright config points the same journeys
 * at its vault folder, so every M1/M2 journey exercises both transports.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import type { Locator, Page } from "@playwright/test"

import { expect } from "./fixtures.ts"

const serverVault = process.env.ROCKY_SERVER_E2E_VAULT
const serverPassword = process.env.ROCKY_E2E_PASSWORD ?? "rocky-e2e-only"

/** Puts files into the vault the app opens, as another tool would. */
export async function seedBrowserVault(
  page: Page,
  files: Record<string, string | number[]>,
): Promise<void> {
  if (serverVault) {
    for (const [path, text] of Object.entries(files)) {
      const file = join(serverVault, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(
        file,
        typeof text === "string" ? text : Uint8Array.from(text),
      )
    }
    return
  }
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
      await writable.write(
        typeof text === "string" ? text : Uint8Array.from(text),
      )
      await writable.close()
    }
  }, files)
}

/** Removes a file from the vault the app opened, as another tool would. */
export async function removeBrowserVault(
  page: Page,
  path: string,
): Promise<void> {
  if (serverVault) {
    rmSync(join(serverVault, path), { recursive: true, force: true })
    return
  }
  await page.evaluate(async (wanted) => {
    const opfs = await navigator.storage.getDirectory()
    let folder = await opfs.getDirectoryHandle("vaults")
    folder = await folder.getDirectoryHandle("My vault")
    const parts = wanted.split("/")
    const name = parts.pop() as string
    for (const part of parts) folder = await folder.getDirectoryHandle(part)
    await folder.removeEntry(name)
  }, path)
}

/** The text of a file in the vault the app opened, or null when there is none. */
export async function readBrowserVault(
  page: Page,
  path: string,
): Promise<string | null> {
  const bytes = await readBrowserVaultBytes(page, path)
  // With the byte order mark, which a decoder leaves out by default.
  return bytes && new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
}

/** The bytes of a file in the vault the app opened, or null when there is none. */
export async function readBrowserVaultBytes(
  page: Page,
  path: string,
): Promise<Uint8Array | null> {
  if (serverVault) {
    try {
      return readFileSync(join(serverVault, path))
    } catch {
      return null
    }
  }
  const bytes = await page.evaluate(async (wanted) => {
    const opfs = await navigator.storage.getDirectory()
    let folder = await opfs.getDirectoryHandle("vaults")
    folder = await folder.getDirectoryHandle("My vault")
    const parts = wanted.split("/")
    const name = parts.pop() as string
    const isOneOf = (error: unknown, ...names: string[]) =>
      error instanceof DOMException && names.includes(error.name)
    let file: FileSystemFileHandle
    try {
      for (const part of parts) folder = await folder.getDirectoryHandle(part)
      file = await folder.getFileHandle(name)
    } catch (error) {
      if (isOneOf(error, "NotFoundError")) return null
      throw error
    }
    for (;;) {
      const now = await file.getFile().catch((error: unknown) => {
        if (isOneOf(error, "NotFoundError")) return null
        throw error
      })
      if (!now) return null
      try {
        return [...new Uint8Array(await now.arrayBuffer())]
      } catch (error) {
        // Rocky saved it since `getFile`, whose content is gone. The file is
        // there, with what was saved.
        if (!isOneOf(error, "NotFoundError", "NotReadableError")) throw error
      }
    }
  }, path)
  return bytes && Uint8Array.from(bytes)
}

export function sidebar(page: Page): Locator {
  return page.getByRole("navigation", { name: "Vault" })
}

/**
 * Opens the tree's file `name` in a tab that stays, with Ctrl+click. A plain
 * click's tab is temporary, and the next file takes its place.
 */
export async function openKept(page: Page, name: string): Promise<void> {
  await sidebar(page)
    .getByRole("button", { name, exact: true })
    .click({ modifiers: ["ControlOrMeta"] })
}

/** Opens the name field of a new file of `type`, from the tree's New file. */
export async function newFile(page: Page, type: string): Promise<void> {
  await sidebar(page).getByRole("button", { name: "New file" }).click()
  await page
    .getByRole("menu", { name: "New file" })
    .getByRole("menuitem", { name: type, exact: true })
    .click()
}

/** Picks `action` in the menu of the tree's row `name`. */
export async function rowAction(
  page: Page,
  name: string,
  action: string,
): Promise<void> {
  await sidebar(page)
    .getByRole("treeitem", { name, exact: true })
    .click({ button: "right" })
  await page
    .getByRole("menu", { name, exact: true })
    .getByRole("menuitem", { name: action, exact: true })
    .click()
}

/** Opens every folder of the tree, which starts with all of them closed. */
export async function expandTree(page: Page): Promise<void> {
  await sidebar(page)
    .getByRole("button", { name: "Expand all", exact: true })
    .click()
}

/** The vault picker's button that opens the vault. */
export const openVaultButton = serverVault
  ? "Open server vault"
  : "Open browser vault"

/** Signs in to the server when it asks for it; its vault then opens. */
export async function signInToServer(page: Page): Promise<void> {
  // A reload keeps the session; a new context starts at the sign-in screen.
  const password = page.getByLabel("Password")
  await expect(password.or(page.locator("[data-shell]"))).toBeVisible()
  if (await password.isVisible()) {
    await password.fill(serverPassword)
    await page.getByRole("button", { name: "Sign in" }).click()
  }
}

/**
 * Gets to the vault picker, where the web starts when no vault was opened
 * before. The server starts in its vault, which is left for it.
 */
export async function reachVaultPicker(page: Page): Promise<void> {
  if (!serverVault) return
  await signInToServer(page)
  await dismissProfileDialog(page)
  const phone = onPhone(page)
  if (phone) await openDrawer(page)
  await switchVault(page)
  await vaultReady(page)
  // As the web starts: with the drawer closed.
  const drawer = page.getByRole("dialog", { name: "Left sidebar" })
  if (phone && (await drawer.isVisible())) {
    await page.keyboard.press("Escape")
    await expect(drawer).toHaveCount(0)
  }
}

/** Whether the sidebars are drawers, where the tree and the ribbon are. */
function onPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? 0) <= 640
}

async function openDrawer(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open sidebar", exact: true }).click()
}

/** Leaves the open vault, for the vault picker. */
export async function switchVault(page: Page): Promise<void> {
  await page
    .getByRole("region", { name: "Ribbon" })
    .getByRole("button", { name: "Switch vault" })
    .click()
}

/** Opens the vault from wherever the app starts. */
export async function openBrowserVault(page: Page): Promise<void> {
  if (serverVault) {
    const needsProfile = !existsSync(join(serverVault, ".rocky/settings.json"))
    await signInToServer(page)
    await vaultReady(page)
    const button = page.getByRole("button", { name: openVaultButton })
    // The test left the vault for the picker.
    if (await button.isVisible()) {
      const opened = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/vault/openVault",
      )
      await button.click()
      await opened
      await vaultReady(page)
    }
    if (needsProfile) {
      await expect(
        page.getByRole("dialog", { name: "Choose a profile" }),
      ).toBeVisible()
    }
  } else {
    await page.getByRole("button", { name: openVaultButton }).click()
  }
  await dismissProfileDialog(page)
  // On a phone the web's journeys opened the drawer, for the picker in it.
  if (serverVault && onPhone(page)) await openDrawer(page)
  await expect(sidebar(page)).toBeVisible()
}

/** Waits until no vault is opening: the app, on screen all along, can be used. */
export async function vaultReady(page: Page): Promise<void> {
  await expect(page.locator('[data-shell][aria-busy="false"]')).toBeVisible()
}

/** Loads the page again, which opens the vault opened last. */
export async function reloadVault(page: Page): Promise<void> {
  await page.reload()
  if (serverVault) return openBrowserVault(page)
  await dismissProfileDialog(page)
  await expect(page.getByRole("heading", { name: "My vault" })).toBeVisible()
}

/**
 * Closes the profile dialog a vault without saved settings opens with (issue
 * #106); the vault then has its default settings, as before profiles.
 */
export async function dismissProfileDialog(page: Page): Promise<void> {
  // The dialog, if there is one, comes as the vault is ready.
  await vaultReady(page)
  const dialog = page.getByRole("dialog", { name: "Choose a profile" })
  const tree = onPhone(page)
    ? page.getByRole("button", { name: "Open sidebar", exact: true })
    : sidebar(page)
  await expect(
    dialog.or(tree).or(sidebar(page)).filter({ visible: true }).first(),
  ).toBeVisible()
  if (await dialog.isVisible()) {
    await dialog.getByRole("button", { name: "Close Choose a profile" }).click()
    await expect(dialog).toHaveCount(0)
  }
}
