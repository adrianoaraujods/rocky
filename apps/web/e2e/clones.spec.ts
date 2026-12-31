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

const SHARED = "/*---\ntitle: Shared note\ntags: [keep]\n---*/\nBody stays.\n"
const HUB = "/*---\nparents: [./Plain]\n---*/\nHub text.\n"

/** The settings of a folder that shows what is at `path` too. */
const shows = (path: string) => `{ "items": ["/${path}"] }\n`

test("clones are marked in every folder that shows them; removing one leaves the note and home deletion trashes the file", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home/Shared.typ": SHARED,
    "Archive/Keep.typ": "Keep",
    "Archive/.rocky.json": shows("Home/Shared.typ"),
    "Plain/Plain.typ": "Plain",
    "Plain/.rocky.json": shows("Home/Shared.typ"),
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
    '[data-path="Home/Shared.typ"][data-clone-parent="Plain"]',
  )

  // The one file has one home and two visibly distinct overlay positions.
  await expect(home).toHaveCount(1)
  await expect(archiveClone).toHaveCount(1)
  await expect(plainClone).toHaveCount(1)
  await expect(home.getByText("Clone", { exact: true })).toHaveCount(0)
  await expect(archiveClone.getByText("Clone", { exact: true })).toBeVisible()
  await expect(plainClone.getByText("Clone", { exact: true })).toBeVisible()

  // Removing one changes neither the note nor its other positions, and does not
  // put anything in the trash.
  await plainClone
    .getByRole("button", { name: "Remove clone Shared", exact: true })
    .click()
  await expect(plainClone).toHaveCount(0)
  await expect(home).toHaveCount(1)
  await expect(archiveClone).toHaveCount(1)
  expect(await readBrowserVault(page, "Home/Shared.typ")).toBe(SHARED)
  expect(
    await readBrowserVault(page, ".rocky/trash/Home/Shared.typ"),
  ).toBeNull()

  await archiveClone
    .getByRole("button", { name: "Remove clone Shared", exact: true })
    .click()
  await expect(archiveClone).toHaveCount(0)
  expect(await readBrowserVault(page, "Home/Shared.typ")).toBe(SHARED)

  // The home still owns the file: deleting it removes that file to trash.
  await home.getByRole("button", { name: "Delete Shared", exact: true }).click()
  await expect(home).toHaveCount(0)
  expect(await readBrowserVault(page, "Home/Shared.typ")).toBeNull()
  expect(
    await readBrowserVault(page, ".rocky/trash/Home/Shared.typ"),
  ).toContain("Body stays.")
})

test("a note's first real child keeps the clones of it", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Hub.typ": HUB,
    "Plain/Plain.typ": "Plain",
    "Plain/.rocky.json": shows("Hub.typ"),
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  await expandTree(page)
  // The note that moves is open, and is edited after.
  await tree.locator('[data-path="Hub.typ"]:not([data-clone-parent])').click()
  await expect(page.getByRole("article", { name: "Hub" })).toBeVisible({
    timeout: 60_000,
  })

  await tree
    .locator('[data-path="Hub.typ"]:not([data-clone-parent])')
    .click({ button: "right" })
  await page.getByRole("menuitem", { name: "New note inside" }).click()
  const name = tree.getByRole("textbox", { name: "Note name" })
  await name.fill("Garden")
  await name.press("Enter")

  await expect(
    tree.locator('[data-path="Hub/Garden.typ"]').first(),
  ).toBeVisible()
  await tree.getByRole("button", { name: "Collapse all", exact: true }).click()
  await expandTree(page)
  const under = (note: string, parent: string) =>
    tree.locator(`[data-path="${note}"][data-clone-parent="${parent}"]`)
  // The folder is where the note was, with what is in it.
  await expect(under("Hub", "Plain")).toHaveCount(1)
  await expect(tree.locator('[data-path="Hub/Garden.typ"]')).toHaveCount(2)
  expect(await readBrowserVault(page, "Plain/.rocky.json")).toBe(shows("Hub"))

  await page.getByRole("tab", { name: "Hub", exact: true }).click()
  const hub = page.getByRole("article", { name: "Hub", exact: true })
  await hub.getByRole("button", { name: "Source", exact: true }).click()
  await hub.getByRole("textbox", { name: "Hub source" }).click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type(" More")
  // A name in `parents` is text as any other.
  await expect
    .poll(() => readBrowserVault(page, "Hub/Hub.typ"))
    .toBe(`${HUB} More`)
})

test("everything under a folder or its clone expands and collapses apart from its other positions", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Shared.typ": "Shared.\n",
    "Hub/Hub.typ": "Hub text.\n",
    "Hub/.rocky.json": shows("Shared.typ"),
    "Plain/Plain.typ": "Plain",
    "Plain/.rocky.json": shows("Hub"),
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  const hub = tree.locator('[data-path="Hub"]:not([data-clone-parent])')
  const hubClone = tree.locator('[data-path="Hub"][data-clone-parent="Plain"]')
  const plain = tree.getByRole("treeitem", { name: "Plain", exact: true })

  // Clones come after the vault's first reading.
  await plain.hover()
  await plain.getByRole("button", { name: "Expand all in Plain" }).click()
  await expect(hubClone).toHaveAttribute("aria-expanded", "true")
  await expect(hub).toHaveAttribute("aria-expanded", "false")

  await hub.hover()
  await hub.getByRole("button", { name: "Expand all in Hub" }).click()
  await hubClone.hover()
  await hubClone.getByRole("button", { name: "Collapse all in Hub" }).click()
  await expect(hubClone).toHaveAttribute("aria-expanded", "false")
  await expect(hub).toHaveAttribute("aria-expanded", "true")

  await hubClone.getByRole("button", { name: "Expand all in Hub" }).click()
  await plain.hover()
  await plain.getByRole("button", { name: "Collapse all in Plain" }).click()
  await expect(hubClone).toHaveCount(0)
  await plain.getByRole("button", { name: "Open folder Plain" }).click()
  await expect(hubClone).toHaveAttribute("aria-expanded", "false")
  await expect(hub).toHaveAttribute("aria-expanded", "true")
})
