import type { Page } from "@playwright/test"

import {
  dismissProfileDialog,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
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
 * Has the browser forget, from the next load on, that it granted access to
 * picked folders, as after a restart: asking again answers `answer` and is counted in
 * `window.permissionRequests`.
 */
async function revokeFolderAccess(page: Page, answer: PermissionState) {
  await page.addInitScript((given) => {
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

function toasts(page: Page) {
  return page.getByRole("region", { name: "Notifications" })
}

function recentVaults(page: Page) {
  return page.getByRole("list", { name: "Recent vaults" })
}

/** The entry that opens the vault `name`, not the button that removes it. */
function recentVault(page: Page, name: string) {
  return recentVaults(page).getByRole("button", {
    name: new RegExp(`^${name}`),
  })
}

function removeButton(page: Page, name: string) {
  return page.getByRole("button", { name: `Remove ${name} from recent vaults` })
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

  test("a vault opened after another shows its own files, not those of the same names in the other", async ({
    page,
  }) => {
    const home = '#read("part.txt")\n\n#import "Part.typ": word\n#word\n'
    await pickFolderWithoutDialog(page, "Notes")
    await page.goto("/")
    await seedBrowserVault(page, {
      "Home.typ": home,
      "part.txt": "one",
      "Part.typ": "#let word = [one]",
    })
    await seedFolder(page, "Notes", {
      "Home.typ": home,
      "part.txt": "two, longer",
      "Part.typ": "#let word = [two, longer]",
    })
    /** Opens Home, and gives its frames as they are drawn. */
    const drawn = async () => {
      await sidebar(page)
        .getByRole("button", { name: "Home", exact: true })
        .click()
      const note = page.getByRole("article", { name: "Home", exact: true })
      const frames = note.getByRole("figure", { name: "Rendered Typst" })
      await expect(frames).toHaveCount(2, { timeout: 60_000 })
      await expect(note.locator(".cm-lint-marker-error")).toHaveCount(0)
      return frames.evaluateAll((all) => all.map(({ innerHTML }) => innerHTML))
    }

    await openBrowserVault(page)
    const first = await drawn()
    await sidebar(page).getByRole("button", { name: "Switch vault" }).click()
    await page.getByRole("button", { name: "Open folder…" }).click()
    await expect(
      page.getByRole("dialog", { name: "Choose a profile" }),
    ).toBeVisible()
    await dismissProfileDialog(page)
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible()
    const second = await drawn()

    expect(second[0]).not.toBe(first[0])
    expect(second[1]).not.toBe(first[1])
  })

  test("pick a folder as a vault, edit its real files, and have it open after a reload", async ({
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
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible()
    await expect(
      sidebar(page).getByRole("button", { name: "Ideas", exact: true }),
    ).toBeVisible()
  })

  test("leaving a vault in one browser tab does not forget the one another tab has open", async ({
    page,
  }) => {
    await page.goto("/")
    await openBrowserVault(page)
    const other = await page.context().newPage()
    await pickFolderWithoutDialog(other, "Notes")
    // Rocky starts on the vault the first tab has open.
    await other.goto("/")
    await sidebar(other).getByRole("button", { name: "Switch vault" }).click()
    await other.getByRole("button", { name: "Open folder…" }).click()
    await expect(
      other.getByRole("dialog", { name: "Choose a profile" }),
    ).toBeVisible()
    await dismissProfileDialog(other)
    const notes = other.getByRole("heading", { name: "Notes" })
    await expect(notes).toBeVisible()

    await sidebar(page).getByRole("button", { name: "Switch vault" }).click()
    await expect(recentVaults(page)).toBeVisible()
    await other.reload()

    await expect(notes).toBeVisible()
  })

  test("a folder that is gone shows the picker with a message that names it", async ({
    page,
  }) => {
    await pickFolderWithoutDialog(page, "Notes")
    await page.goto("/")
    await seedFolder(page, "Notes", { "Ideas.typ": "= Ideas\n" })
    await page.getByRole("button", { name: "Open folder…" }).click()
    await expect(
      page.getByRole("dialog", { name: "Choose a profile" }),
    ).toBeVisible()
    await dismissProfileDialog(page)
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible()

    // Deleted while the app is closed: from a page without it.
    await page.route("**/blank", (route) =>
      route.fulfill({ contentType: "text/html", body: "Blank" }),
    )
    await page.goto("/blank")
    await page.evaluate(async () => {
      const opfs = await navigator.storage.getDirectory()
      const picked = await opfs.getDirectoryHandle("picked")
      await picked.removeEntry("Notes", { recursive: true })
    })
    await page.goto("/")

    await expect(toasts(page)).toContainText("Notes could not be opened")
    await expect(
      page.getByRole("button", { name: "Open folder…" }),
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

    await sidebar(page).getByRole("button", { name: "Switch vault" }).click()
    await page.getByRole("button", { name: "Open folder…" }).click()
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible()
    await sidebar(page).getByRole("button", { name: "Switch vault" }).click()

    await expect(recentVault(page, "Notes")).toHaveCount(1)
  })

  test("a folder taken off the recent vaults keeps its files, and is listed again once opened", async ({
    page,
  }) => {
    await pickFolderWithoutDialog(page, "Notes")
    await page.goto("/")
    await seedFolder(page, "Notes", { "Ideas.typ": "= Ideas\n" })
    await page.getByRole("button", { name: "Open folder…" }).click()
    await expect(
      page.getByRole("dialog", { name: "Choose a profile" }),
    ).toBeVisible()
    await dismissProfileDialog(page)
    await sidebar(page).getByRole("button", { name: "Switch vault" }).click()

    await recentVault(page, "Notes").hover()
    await removeButton(page, "Notes").click()
    await expect(recentVaults(page)).toHaveCount(0)
    await page.reload()
    await expect(
      page.getByRole("heading", { name: "Open a vault to start" }),
    ).toBeVisible()
    expect(await readFolder(page, "Notes", "Ideas.typ")).toBe("= Ideas\n")

    await page.getByRole("button", { name: "Open folder…" }).click()
    await expect(
      sidebar(page).getByRole("button", { name: "Ideas", exact: true }),
    ).toBeVisible()
    await sidebar(page).getByRole("button", { name: "Switch vault" }).click()
    await expect(recentVault(page, "Notes")).toBeVisible()
  })

  test("a folder whose access takes a click waits for it in the picker, as the first recent vault", async ({
    page,
  }) => {
    await pickFolderWithoutDialog(page, "Notes")
    await page.goto("/")
    await openBrowserVault(page)
    await sidebar(page).getByRole("button", { name: "Switch vault" }).click()
    await seedFolder(page, "Notes", { "Ideas.typ": "= Ideas\n" })
    await page.getByRole("button", { name: "Open folder…" }).click()
    await expect(
      page.getByRole("dialog", { name: "Choose a profile" }),
    ).toBeVisible()
    await dismissProfileDialog(page)
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible()

    // Access refused: the vault stays closed and the user is told why.
    await revokeFolderAccess(page, "denied")
    await page.reload()
    await expect(recentVaults(page).getByRole("listitem")).toHaveText([
      "Notes",
      "My vault",
    ])
    await expect(page.getByRole("alert")).toHaveCount(0)
    await expect(toasts(page).getByRole("listitem")).toHaveCount(0)
    await recentVault(page, "Notes").click()
    await expect(toasts(page)).toContainText("could not be opened")
    await expect(toasts(page)).toContainText("access")
    // It stays until the user has read it.
    await toasts(page).getByRole("button", { name: "Dismiss" }).click()
    await expect(toasts(page).getByRole("listitem")).toHaveCount(0)

    // Access granted: the vault opens.
    await revokeFolderAccess(page, "granted")
    await page.reload()
    await recentVault(page, "Notes").click()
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

test("a reload opens the browser vault again, and the picker once the user left it", async ({
  page,
}) => {
  await page.goto("/")
  await openBrowserVault(page)
  await editNote(page, "Welcome", "Remembered.")
  const vault = page.getByRole("heading", { name: "My vault" })
  const welcome = page.getByRole("tab", { name: "Welcome" })
  await expect
    .poll(() => readBrowserVault(page, ".rocky/layout.json"))
    .toContain("Welcome.typ")

  await page.reload()
  await expect(vault).toBeVisible()
  await expect(welcome).toBeVisible()

  await sidebar(page).getByRole("button", { name: "Switch vault" }).click()
  const recent = recentVault(page, "My vault")
  await expect(recent).toBeVisible()
  await page.reload()
  await expect(recent).toBeVisible()
  await expect(vault).toHaveCount(0)

  // It stays in the recent vaults, and opening it is remembered again.
  await recent.click()
  await expect(vault).toBeVisible()
  await page.reload()
  await expect(vault).toBeVisible()
  await expect(welcome).toBeVisible()
})

test("a vault taken off the recent vaults is not opened at the next start", async ({
  page,
}) => {
  await page.goto("/")
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Switch vault" }).click()
  const remove = removeButton(page, "My vault")
  // Shown by the pointer or the keyboard focus on its entry.
  await page.mouse.move(0, 0)
  await expect(remove).toHaveCSS("opacity", "0")
  await recentVault(page, "My vault").hover()
  await expect(remove).toHaveCSS("opacity", "1")
  await page.mouse.move(0, 0)
  await expect(remove).toHaveCSS("opacity", "0")

  // Another tab of the browser has it open, so it is the one to start on.
  const other = await page.context().newPage()
  await other.goto("/")
  await recentVault(other, "My vault").click()
  const vault = other.getByRole("heading", { name: "My vault" })
  await expect(vault).toBeVisible()
  await other.reload()
  await expect(vault).toBeVisible()

  await page.bringToFront()
  await page.getByRole("button", { name: "Open browser vault" }).focus()
  await page.keyboard.press("Tab")
  await page.keyboard.press("Tab")
  await expect(remove).toBeFocused()
  await expect(remove).toHaveCSS("opacity", "1")
  await page.keyboard.press("Enter")
  await expect(
    page.getByRole("heading", { name: "Open a vault to start" }),
  ).toBeVisible()

  await other.reload()
  await expect(
    other.getByRole("heading", { name: "Open a vault to start" }),
  ).toBeVisible()
  await expect(vault).toHaveCount(0)
})

test.describe("on a touch screen", () => {
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "Firefox does not emulate a coarse pointer",
  )
  test.use({ hasTouch: true, isMobile: true })

  test("the button that removes a recent vault always shows", async ({
    page,
  }) => {
    await page.goto("/")
    await openBrowserVault(page)
    await sidebar(page).getByRole("button", { name: "Switch vault" }).click()

    const remove = removeButton(page, "My vault")
    await expect(remove).toHaveCSS("opacity", "1")
    await remove.tap()
    await expect(recentVaults(page)).toHaveCount(0)
  })
})
