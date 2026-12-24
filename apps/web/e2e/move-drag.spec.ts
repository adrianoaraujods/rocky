import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** The tree row of the entry at `path`: what a drag picks up or drops on. */
function row(page: Page, path: string) {
  return sidebar(page).locator(`[data-path="${path}"]`)
}

test("a note dragged onto a folder moves it, and its open tab follows", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Work/Ideas.typ": "= Ideas\n",
    "Shelf/Shelf.typ": "= Shelf\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
  const tree = sidebar(page)

  // Editing the open note before the drag: its edits must reach the file
  // before the file moves.
  await tree.getByRole("button", { name: "Ideas", exact: true }).click()
  const ideas = page.getByRole("article", { name: "Ideas", exact: true })
  await ideas.getByRole("textbox", { name: "Ideas source" }).focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("Typed before the move.")

  // Dragging the note onto a folder moves it there. The move is asynchronous,
  // so the vault is polled until the file has landed.
  await row(page, "Work/Ideas.typ").dragTo(row(page, "Shelf"))
  await expect
    .poll(() => readBrowserVault(page, "Shelf/Ideas.typ"))
    .toContain("Typed before the move.")
  await expect.poll(() => readBrowserVault(page, "Work/Ideas.typ")).toBeNull()
  // The open tab follows the note to its new place.
  await expect(
    page.getByRole("article", { name: "Ideas", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()

  await page.reload()
  await openBrowserVault(page)
  await expandTree(page)
  expect(await readBrowserVault(page, "Shelf/Ideas.typ")).toContain(
    "Typed before the move.",
  )
})

test("a folder dragged onto a folder moves the pair, folder note and all", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Projects/Projects.typ": "= All projects\n",
    "Projects/Rocky.typ": "= Rocky\n",
    "Shelf/Shelf.typ": "= Shelf\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
  const tree = sidebar(page)

  // Dragging the folder onto another folder moves the folder and its folder
  // note together, pair and all. The move is asynchronous, so the vault is
  // polled until the pair has landed.
  await row(page, "Projects").dragTo(row(page, "Shelf"))
  await expect
    .poll(() => readBrowserVault(page, "Shelf/Projects/Projects.typ"))
    .toBe("= All projects\n")
  await expect
    .poll(() => readBrowserVault(page, "Shelf/Projects/Rocky.typ"))
    .toBe("= Rocky\n")
  await expect
    .poll(() => readBrowserVault(page, "Projects/Projects.typ"))
    .toBeNull()
  await expect
    .poll(() => readBrowserVault(page, "Projects/Rocky.typ"))
    .toBeNull()
  await expect(
    tree.getByRole("button", { name: "Projects", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Rocky", exact: true }),
  ).toBeVisible()

  // The folder's own note opens from its new place, with its text.
  await tree.getByRole("button", { name: "Projects", exact: true }).click()
  const note = page.getByRole("article", { name: "Projects", exact: true })
  await expect(note).toBeVisible()
  await page
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Source" })
    .click()
  await expect(
    note.getByRole("textbox", { name: "Projects source" }),
  ).toContainText("All projects")
})

/** Holds the dragged row over the middle of the row at `path`. */
async function dragOver(page: Page, path: string) {
  const box = await row(page, path).boundingBox()
  if (!box) throw new Error(`${path} has no box`)
  // The browser reports a drag's place on the move after it.
  await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 4 })
  await page.mouse.move(box.x + 62, box.y + box.height / 2)
}

async function pickUp(page: Page, path: string) {
  await row(page, path).hover()
  await page.mouse.down()
}

test("a drag names its destination, refuses what moves nothing, and Escape cancels", async ({
  page,
  browserName,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Shelf/Old.typ": "= Old\n",
    "Work/Clients/Acme.typ": "= Acme\n",
    "Work/Ideas.typ": "= Ideas\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
  const hint = sidebar(page).getByRole("status")

  await pickUp(page, "Work")
  await dragOver(page, "Work/Clients")
  await expect(hint).toHaveText("Work can't go inside itself")
  await page.mouse.up()
  await expect(hint).toHaveCount(0)

  // A file stands for the folder it is in.
  await pickUp(page, "Work/Ideas.typ")
  await dragOver(page, "Work/Clients")
  await expect(hint).toHaveText("Move Ideas to Clients")
  await dragOver(page, "Shelf/Old.typ")
  await expect(hint).toHaveText("Move Ideas to Shelf")
  // Playwright passes Escape on to a drag only in Chromium.
  if (browserName === "chromium") {
    await page.keyboard.press("Escape")
    await expect(hint).toHaveCount(0)
    await page.mouse.up()
    await expect(row(page, "Work/Ideas.typ")).toBeVisible()
    await pickUp(page, "Work/Ideas.typ")
    await dragOver(page, "Shelf/Old.typ")
  }
  await page.mouse.up()
  await expect(row(page, "Shelf/Ideas.typ")).toBeVisible()
  expect(await readBrowserVault(page, "Shelf/Ideas.typ")).toBe("= Ideas\n")
  expect(await readBrowserVault(page, "Work/Clients/Acme.typ")).toBe("= Acme\n")
})

test("a closed folder opens under a resting drag", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Welcome.typ": "= Welcome\n",
    "Work/Clients/Acme.typ": "= Acme\n",
  })
  await openBrowserVault(page)
  await expect(row(page, "Work/Clients")).toHaveCount(0)

  await pickUp(page, "Welcome.typ")
  await dragOver(page, "Work")
  await expect(row(page, "Work/Clients")).toBeVisible()
  await dragOver(page, "Work/Clients")
  await page.mouse.up()

  await expect
    .poll(() => readBrowserVault(page, "Work/Clients/Welcome.typ"))
    .toBe("= Welcome\n")
})

test("a drag near the bottom scrolls to the folders below", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 500 })
  await page.goto("/")
  const folders = Array.from({ length: 40 }, (_, at) => `Folder ${at + 10}`)
  await seedBrowserVault(
    page,
    Object.fromEntries(folders.map((name) => [`${name}/${name}.typ`, name])),
  )
  await openBrowserVault(page)
  const last = row(page, "Folder 49")
  await expect(last).not.toBeInViewport()

  await pickUp(page, "Folder 10")
  const box = await row(page, "Folder 10").boundingBox()
  if (!box) throw new Error("Folder 10 has no box")
  await page.mouse.move(box.x + 60, 480, { steps: 4 })
  await page.mouse.move(box.x + 62, 492)
  await expect(last).toBeInViewport({ ratio: 1, timeout: 15_000 })
  // The pointer is still at the edge, so the tree goes on scrolling to its
  // end: until then, the folder is no longer where it was measured.
  await expect
    .poll(() =>
      sidebar(page).evaluate(
        (tree) => tree.scrollHeight - tree.clientHeight - tree.scrollTop,
      ),
    )
    .toBeLessThan(1)
  await dragOver(page, "Folder 49")
  await expect(sidebar(page).getByRole("status")).toHaveText(
    "Move Folder 10 to Folder 49",
  )
  await page.mouse.up()

  await expect
    .poll(() => readBrowserVault(page, "Folder 49/Folder 10/Folder 10.typ"))
    .toBe("Folder 10")
})
