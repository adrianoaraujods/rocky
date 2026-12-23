import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

test.setTimeout(120_000)

test("opens shortcuts from the tree and a vault path link in the browser", async ({
  page,
  context,
}) => {
  const url = "https://example.com/rocky-shortcut"
  await context.route(url, (route) => route.fulfill({ body: "Shortcut page" }))
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#link("/Sites/Docs.url")[docs]\n',
    "Sites/Docs.url": `[InternetShortcut]\r\nURL=${url}\r\n`,
  })
  await openBrowserVault(page)
  await expandTree(page)

  const tree = sidebar(page)
  const fromTree = page.waitForEvent("popup")
  await tree.getByRole("button", { name: "Docs.url", exact: true }).click()
  const treePopup = await fromTree
  await expect(treePopup).toHaveURL(url)
  await treePopup.close()

  await tree.getByRole("button", { name: "Home", exact: true }).click()
  const chip = page.getByRole("link", { name: "/Sites/Docs.url", exact: true })
  await expect(chip).toHaveAttribute("data-link-state", "resolved", {
    timeout: 60_000,
  })
  const fromLink = page.waitForEvent("popup")
  await chip.click()
  const linkPopup = await fromLink
  await expect(linkPopup).toHaveURL(url)
  await linkPopup.close()
})

test("renames, moves and trashes a shortcut through the tree", async ({
  page,
}) => {
  const shortcut = "[InternetShortcut]\r\nURL=https://example.com/\r\n"
  await page.goto("/")
  await seedBrowserVault(page, {
    "Sites/Docs.URL": shortcut,
    "Archive/Index.typ": "= Archive\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
  const tree = sidebar(page)
  await tree.getByRole("button", { name: "Rename Docs.URL" }).click()
  const name = tree.getByRole("textbox", { name: "New name for Docs.URL" })
  await name.fill("Reference")
  await name.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Sites/Reference.URL"))
    .toBe(shortcut)

  await tree
    .locator('[data-path="Sites/Reference.URL"]')
    .dragTo(tree.locator('[data-path="Archive"]'))
  await expect
    .poll(() => readBrowserVault(page, "Archive/Reference.URL"))
    .toBe(shortcut)
  await tree.getByRole("button", { name: "Delete Reference.URL" }).click()
  await expect
    .poll(() => readBrowserVault(page, "Archive/Reference.URL"))
    .toBeNull()
  await expect
    .poll(() => readBrowserVault(page, ".rocky/trash/Archive/Reference.URL"))
    .toBe(shortcut)
})
