import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a note to reach the link picker loads the editor and its workers.
test.setTimeout(120_000)

test("the web tree hides non-note files but keeps their folders and index entries", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "Link from here",
    "report.pdf": "not a note",
    "Assets/photo.png": "not really a png",
  })
  await openBrowserVault(page)

  const tree = sidebar(page)
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()
  // The folder holds only a non-note file, but the disk hierarchy stays visible.
  await expect(tree.getByText("Assets", { exact: true })).toBeVisible()
  await expect(tree.getByText("report.pdf", { exact: true })).toHaveCount(0)
  await expect(tree.getByText("photo.png", { exact: true })).toHaveCount(0)

  // Hiding a file from the tree does not remove it from the vault index: the
  // link picker still offers it (#62, ADR-0027).
  await tree.getByRole("button", { name: "Ideas", exact: true }).click()
  await page.getByRole("textbox", { name: "Ideas source" }).focus()
  await page.keyboard.press("Control+k")
  const picker = page.getByRole("dialog", { name: "Link to a file" })
  await picker.getByLabel("Filter files").fill("photo")
  await expect(picker.getByRole("button", { name: /photo\.png/ })).toBeVisible()
})
