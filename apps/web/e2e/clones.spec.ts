import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first vault open builds the core WASM worker and its index.
test.setTimeout(120_000)

test("parents show marked clones under folders and plain notes; unlinking edits only parents and home deletion trashes the file", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home/Shared.typ":
      "/*---\ntitle: Shared note\nparents:\n  - /Archive\n  - Plain\ntags: [keep]\n---*/\nBody stays.\n",
    "Archive/Keep.typ": "Keep",
    "Plain.typ": "Plain",
  })
  await openBrowserVault(page)
  await expandTree(page)
  const tree = sidebar(page)
  const home = tree.locator(
    '[data-path="Home/Shared.typ"]:not([data-clone-parent])',
  )
  const archiveClone = tree.locator(
    '[data-path="Home/Shared.typ"][data-clone-parent="Archive"]',
  )
  const plainClone = tree.locator(
    '[data-path="Home/Shared.typ"][data-clone-parent="Plain.typ"]',
  )

  // The one file has one home and two visibly distinct overlay positions.
  await expect(home).toHaveCount(1)
  await expect(archiveClone).toHaveCount(1)
  await expect(plainClone).toHaveCount(1)
  await expect(home.getByText("Clone", { exact: true })).toHaveCount(0)
  await expect(archiveClone.getByText("Clone", { exact: true })).toBeVisible()
  await expect(plainClone.getByText("Clone", { exact: true })).toBeVisible()

  // Unlinking a plain-note parent changes YAML, not the note or its other
  // positions, and does not put anything in the trash.
  await plainClone
    .getByRole("button", { name: "Remove clone Shared", exact: true })
    .click()
  await expect(plainClone).toHaveCount(0)
  await expect(home).toHaveCount(1)
  await expect(archiveClone).toHaveCount(1)
  const afterUnlink = await readBrowserVault(page, "Home/Shared.typ")
  expect(afterUnlink).toContain("title: Shared note")
  expect(afterUnlink).toContain("parents:\n  - /Archive\n")
  expect(afterUnlink).not.toContain("Plain")
  expect(afterUnlink).toContain("tags: [keep]")
  expect(afterUnlink?.endsWith("Body stays.\n")).toBe(true)
  expect(
    await readBrowserVault(page, ".rocky/trash/Home/Shared.typ"),
  ).toBeNull()

  // A folder-parent clone unlinks the same way.
  await archiveClone
    .getByRole("button", { name: "Remove clone Shared", exact: true })
    .click()
  await expect(archiveClone).toHaveCount(0)
  expect(await readBrowserVault(page, "Home/Shared.typ")).not.toContain(
    "parents:",
  )

  // The home still owns the file: deleting it removes that file to trash.
  await home.getByRole("button", { name: "Delete Shared", exact: true }).click()
  await expect(home).toHaveCount(0)
  expect(await readBrowserVault(page, "Home/Shared.typ")).toBeNull()
  expect(
    await readBrowserVault(page, ".rocky/trash/Home/Shared.typ"),
  ).toContain("Body stays.")
})
