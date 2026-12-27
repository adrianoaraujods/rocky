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

test("a note's first real child keeps the clones under it, and its own", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Shared.typ": "/*---\nparents: [Hub, Plain]\n---*/\nShared.\n",
    "Hub.typ": "/*---\nparents: [./Plain]\n---*/\nHub text.\n",
    "Plain.typ": "Plain",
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
  // Under Hub, and under Hub's clone below Plain.
  await expect(under("Shared.typ", "Hub/Hub.typ")).toHaveCount(2)
  await expect(under("Shared.typ", "Plain.typ")).toHaveCount(1)
  await expect(under("Hub/Hub.typ", "Plain.typ")).toHaveCount(1)
  expect(await readBrowserVault(page, "Shared.typ")).toContain(
    "parents: [Hub, Plain]",
  )

  await page.getByRole("tab", { name: "Hub", exact: true }).click()
  const hub = page.getByRole("article", { name: "Hub", exact: true })
  await hub.getByRole("button", { name: "Source", exact: true }).click()
  await hub.getByRole("textbox", { name: "Hub source" }).click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type(" More")
  await expect
    .poll(() => readBrowserVault(page, "Hub/Hub.typ"))
    .toContain("More")
  expect(await readBrowserVault(page, "Hub/Hub.typ")).toContain(
    "parents: [Plain]",
  )
})

test("everything under a note or its clone expands and collapses apart from its other positions", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Shared.typ": "/*---\nparents: [Hub]\n---*/\nShared.\n",
    "Hub.typ": "/*---\nparents: [Plain]\n---*/\nHub text.\n",
    "Plain.typ": "Plain",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  const hub = tree.locator('[data-path="Hub.typ"]:not([data-clone-parent])')
  const hubClone = tree.locator(
    '[data-path="Hub.typ"][data-clone-parent="Plain.typ"]',
  )
  const plain = tree.getByRole("treeitem", { name: "Plain", exact: true })
  const all = (action: "Expand" | "Collapse", name: string) => ({
    name: `${action} all in ${name}`,
    exact: true,
  })

  // Clones come after the vault's first reading.
  await plain.hover()
  await plain.getByRole("button", all("Expand", "Plain")).click()
  await expect(hubClone).toHaveAttribute("aria-expanded", "true")
  await expect(hub).toHaveAttribute("aria-expanded", "false")

  await hub.hover()
  await hub.getByRole("button", all("Expand", "Hub")).click()
  await hubClone.hover()
  await hubClone.getByRole("button", all("Collapse", "Hub")).click()
  await expect(hubClone).toHaveAttribute("aria-expanded", "false")
  await expect(hub).toHaveAttribute("aria-expanded", "true")

  await hubClone.getByRole("button", all("Expand", "Hub")).click()
  await plain.hover()
  await plain.getByRole("button", all("Collapse", "Plain")).click()
  await expect(hubClone).toHaveCount(0)
  await plain.getByRole("button", { name: "Open folder Plain" }).click()
  await expect(hubClone).toHaveAttribute("aria-expanded", "false")
  await expect(hub).toHaveAttribute("aria-expanded", "true")
})
