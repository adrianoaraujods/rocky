import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a note to reach the link picker loads the editor and its workers.
test.setTimeout(120_000)

/** A one-pixel PNG: a file the browser cannot decode shows an error instead. */
const PIXEL = [
  ...Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1sAAAAASUVORK5CYII=",
    "base64",
  ),
]

test("the web tree shows enabled images and keeps every file indexed", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "Link from here",
    "report.docx": "not a note",
    "Assets/photo.png": PIXEL,
  })
  await openBrowserVault(page)
  await expandTree(page)

  const tree = sidebar(page)
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()
  // The folder holds only a non-note file, but the disk hierarchy stays visible.
  await expect(tree.getByText("Assets", { exact: true })).toBeVisible()
  await expect(tree.getByText("report.docx", { exact: true })).toHaveCount(0)
  await tree.getByRole("button", { name: "photo.png", exact: true }).click()
  await expect(page.getByRole("tab", { name: "photo.png" })).toBeVisible()
  await expect(page.getByRole("img", { name: "photo.png" })).toBeVisible()

  // Disabling Image closes its tab and hides images in the web tree again.
  await page.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByRole("tab", { name: "Plugins" }).click()
  await expect(settings).toContainText("declarative")
  await expect(settings).toContainText("vault:read")
  await settings.getByRole("switch", { name: "Image" }).uncheck()
  await expect
    .poll(async () =>
      JSON.parse(
        (await readBrowserVault(page, ".rocky/settings.json")) ?? "{}",
      ),
    )
    .toMatchObject({ enabledPlugins: ["code", "pdf", "templates"] })
  await page.keyboard.press("Escape")
  await expect(page.getByRole("tab", { name: "photo.png" })).toHaveCount(0)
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
