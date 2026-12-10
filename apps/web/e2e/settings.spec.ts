import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

test.setTimeout(120_000)

async function enterName(page: Page, field: string, name: string) {
  const input = sidebar(page).getByRole("textbox", { name: field })
  await input.fill(name)
  await input.press("Enter")
}

test("notes sharing a name are flagged, and a workspace setting can refuse duplicates", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas\n",
    "Work/Ideas.typ": "= Work ideas\n",
    "Work/Plan.typ": "= Plan\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  // Both notes named Ideas are flagged, each naming the other.
  await expect(
    tree.getByRole("img", { name: /Other notes are also named "Ideas"/ }),
  ).toHaveCount(2)
  await expect(
    tree.getByRole("img", { name: /\(Work\/Ideas\.typ\)/ }),
  ).toHaveCount(1)

  // By default a duplicate name is allowed, with the warning.
  await tree.getByRole("button", { name: "Rename Plan" }).click()
  await enterName(page, "New name for Plan", "ideas")
  await expect(
    tree.getByRole("img", { name: /Other notes are also named/ }),
  ).toHaveCount(3)

  // The setting is saved in the vault and refuses duplicates from then on.
  await tree.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await expect(settings.getByLabel("Allow, with a warning")).toBeChecked()
  await settings.getByLabel("Don't allow").check()
  await expect
    .poll(async () =>
      JSON.parse(
        (await readBrowserVault(page, ".rocky/settings.json")) ?? "{}",
      ),
    )
    .toMatchObject({ noteNameCollisions: "block" })
  await page.keyboard.press("Escape")

  await tree.getByRole("button", { name: "New note", exact: true }).click()
  await enterName(page, "Note name", "IDEAS")
  await expect(tree.getByRole("alert")).toContainText(
    "this vault's settings require note names to be unique",
  )
  await tree.getByRole("textbox", { name: "Note name" }).press("Escape")
  expect(await readBrowserVault(page, "IDEAS.typ")).toBeNull()

  // The setting survives reopening the vault.
  await page.reload()
  await openBrowserVault(page)
  await tree.getByRole("button", { name: "Workspace settings" }).click()
  await expect(
    page
      .getByRole("dialog", { name: "Workspace settings" })
      .getByLabel("Don't allow"),
  ).toBeChecked()
})
