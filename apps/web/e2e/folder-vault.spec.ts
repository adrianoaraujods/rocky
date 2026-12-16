import type { Page } from "@playwright/test"

import {
  dismissProfileDialog,
  openBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/**
 * Playwright cannot drive the system folder dialog, so `showDirectoryPicker`
 * hands over an OPFS folder (`picked/<name>`) instead: a real directory
 * handle, as the dialog would give.
 */
async function pickFolderWithoutDialog(page: Page, name: string) {
  await page.addInitScript((folder) => {
    Object.assign(window, {
      showDirectoryPicker: async () => {
        const opfs = await navigator.storage.getDirectory()
        const picked = await opfs.getDirectoryHandle("picked", { create: true })
        return picked.getDirectoryHandle(folder, { create: true })
      },
    })
  }, name)
}

/** Writes files into the picked folder `folder`, as another tool would. */
async function seedFolder(
  page: Page,
  folder: string,
  files: Record<string, string>,
) {
  await page.evaluate(
    async (seeded) => {
      const opfs = await navigator.storage.getDirectory()
      const picked = await opfs.getDirectoryHandle("picked", { create: true })
      const root = await picked.getDirectoryHandle(seeded.folder, {
        create: true,
      })
      for (const [name, text] of Object.entries(seeded.files)) {
        const file = await root.getFileHandle(name, { create: true })
        const writable = await file.createWritable()
        await writable.write(text)
        await writable.close()
      }
    },
    { folder, files },
  )
}

/** The text of a file in the picked folder `folder`. */
async function readFolder(page: Page, folder: string, name: string) {
  return page.evaluate(
    async (wanted) => {
      const opfs = await navigator.storage.getDirectory()
      const picked = await opfs.getDirectoryHandle("picked")
      const root = await picked.getDirectoryHandle(wanted.folder)
      const file = await root.getFileHandle(wanted.name)
      return (await file.getFile()).text()
    },
    { folder, name },
  )
}

/**
 * Makes the browser forget it granted access to picked folders, as after a
 * restart: asking again answers `answer` and is counted in
 * `window.permissionRequests`.
 */
async function revokeFolderAccess(page: Page, answer: PermissionState) {
  await page.evaluate((given) => {
    const win = window as unknown as { permissionRequests: number }
    win.permissionRequests = 0
    const proto = FileSystemHandle.prototype as unknown as Record<
      string,
      unknown
    >
    proto.queryPermission = async () => "prompt"
    proto.requestPermission = async () => {
      win.permissionRequests++
      return given
    }
  }, answer)
}

function recentVaults(page: Page) {
  return page.getByRole("list", { name: "Recent vaults" })
}

async function editNote(page: Page, name: string, text: string) {
  await sidebar(page).getByRole("button", { name, exact: true }).click()
  const note = page.getByRole("article", { name, exact: true })
  await expect(
    note.getByRole("figure", { name: "Rendered Typst" }).first(),
  ).toBeVisible({ timeout: 60_000 })
  await note.getByRole("textbox", { name: `${name} source` }).focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type(text)
  await expect(page.getByRole("status")).toHaveText("Saved")
}

test.describe("in Chromium", () => {
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "File System Access is Chromium-only",
  )

  test("pick a folder as a vault, edit its real files, and reopen it from recent vaults", async ({
    page,
  }) => {
    await pickFolderWithoutDialog(page, "Notes")
    await page.goto("/")
    await seedFolder(page, "Notes", { "Ideas.typ": "= Ideas\n" })

    // Browser storage stays on offer next to the folder.
    await expect(
      page.getByRole("button", { name: "Open browser vault" }),
    ).toBeVisible()
    await page.getByRole("button", { name: "Open folder…" }).click()
    await expect(
      page.getByRole("dialog", { name: "Choose a profile" }),
    ).toBeVisible()
    await dismissProfileDialog(page)

    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible()
    await editNote(page, "Ideas", "Edited on disk.")
    expect(await readFolder(page, "Notes", "Ideas.typ")).toContain(
      "Edited on disk.",
    )

    await page.reload()
    await recentVaults(page).getByRole("button", { name: "Notes" }).click()
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible()
    await expect(
      sidebar(page).getByRole("button", { name: "Ideas", exact: true }),
    ).toBeVisible()
  })

  test("picking the same folder again keeps one recent vault", async ({
    page,
  }) => {
    await pickFolderWithoutDialog(page, "Notes")
    await page.goto("/")
    await page.getByRole("button", { name: "Open folder…" }).click()
    await expect(
      page.getByRole("dialog", { name: "Choose a profile" }),
    ).toBeVisible()
    await dismissProfileDialog(page)
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible()

    await page.reload()
    await page.getByRole("button", { name: "Open folder…" }).click()
    await dismissProfileDialog(page)
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible()
    await page.reload()

    await expect(
      recentVaults(page).getByRole("button", { name: "Notes" }),
    ).toHaveCount(1)
  })

  test("reopening a recent folder asks for access again", async ({ page }) => {
    await pickFolderWithoutDialog(page, "Notes")
    await page.goto("/")
    await seedFolder(page, "Notes", { "Ideas.typ": "= Ideas\n" })
    await page.getByRole("button", { name: "Open folder…" }).click()
    await expect(
      page.getByRole("dialog", { name: "Choose a profile" }),
    ).toBeVisible()
    await dismissProfileDialog(page)
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible()

    // Access refused: the vault stays closed and the user is told why.
    await page.reload()
    await revokeFolderAccess(page, "denied")
    await recentVaults(page).getByRole("button", { name: "Notes" }).click()
    await expect(page.getByRole("alert")).toContainText("could not be opened")
    await expect(page.getByRole("alert")).toContainText("access")

    // Access granted: the vault opens.
    await page.reload()
    await revokeFolderAccess(page, "granted")
    await recentVaults(page).getByRole("button", { name: "Notes" }).click()
    await expect(
      sidebar(page).getByRole("button", { name: "Ideas", exact: true }),
    ).toBeVisible()
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { permissionRequests: number })
            .permissionRequests,
      ),
    ).toBe(1)
  })
})

test("where folder access is missing, only browser storage is offered", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "firefox", "Firefox has no File System Access")
  await page.goto("/")

  await expect(
    page.getByRole("button", { name: "Open browser vault" }),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Open folder…" })).toHaveCount(
    0,
  )
})

test("a browser vault is listed in recent vaults and reopens", async ({
  page,
}) => {
  await page.goto("/")
  await openBrowserVault(page)
  await editNote(page, "Welcome", "Remembered.")

  await page.reload()
  await recentVaults(page).getByRole("button", { name: "My vault" }).click()

  await expect(page.getByRole("heading", { name: "My vault" })).toBeVisible()
  await expect(
    sidebar(page).getByRole("button", { name: "Welcome", exact: true }),
  ).toBeVisible()
})
