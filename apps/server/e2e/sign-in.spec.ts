import { readFileSync } from "node:fs"

import {
  openVaultButton,
  seedBrowserVault,
  switchVault,
} from "../../web/e2e/browser-vault.ts"
import { expect, test } from "../../web/e2e/fixtures.ts"
import { password, seed, vaultFile } from "./server.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

test("sign in, open a note, edit it, and find the edit after a reload", async ({
  page,
  browserName,
}) => {
  const name = browserName === "firefox" ? "firefox" : "chromium"
  await seedBrowserVault(page, seed)
  await page.goto("/")

  // Signed out: the sign-in screen, and a wrong password is refused.
  await page.getByLabel("Password").fill("not the password")
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByRole("alert")).toBeVisible()

  await page.getByLabel("Password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
  const profile = page.getByRole("dialog", { name: "Choose a profile" })
  await expect(profile).toBeVisible()
  await profile.getByRole("button", { name: "Close Choose a profile" }).click()

  const tree = page.getByRole("navigation", { name: "Vault" })
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()
  await tree.getByText("Journeys", { exact: true }).click()
  await tree.getByRole("button", { name, exact: true }).click()

  const note = page.getByRole("article", { name, exact: true })
  await expect(
    note.getByRole("figure", { name: "Rendered Typst" }).first(),
  ).toBeVisible({ timeout: 60_000 })
  await note.getByRole("textbox", { name: `${name} source` }).focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("Edited in the browser.")
  await expect(page.getByRole("status")).toHaveText("Saved")
  expect(readFileSync(vaultFile(`Journeys/${name}.typ`), "utf8")).toContain(
    "Edited in the browser.",
  )

  // The session cookie keeps the browser signed in across a reload, which
  // opens the vault at once, from the picker too.
  await switchVault(page)
  await expect(
    page.getByRole("button", { name: openVaultButton }),
  ).toBeVisible()
  await expect(tree.getByText("Journeys", { exact: true })).toHaveCount(0)
  await page.reload()
  await tree.getByText("Journeys", { exact: true }).click()
  await tree.getByRole("button", { name, exact: true }).click()
  const reopened = page.getByRole("article", { name, exact: true })
  await reopened.getByRole("textbox", { name: `${name} source` }).focus()
  await page.keyboard.press("ControlOrMeta+End")
  await expect(
    reopened.locator(".cm-line", { hasText: "Edited in the browser." }),
  ).toBeVisible()
})
