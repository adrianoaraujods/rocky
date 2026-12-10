import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

test("Ctrl+K opens the link picker, and the selected text becomes the link text", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "Welcome home",
    "Ideas.typ": "= Ideas\n",
    "photo.png": "not a note",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()

  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("Control+a")
  // Ctrl+K overrides CodeMirror's default binding and opens the picker.
  await page.keyboard.press("Control+k")

  const picker = page.getByRole("dialog", { name: "Link to a file" })
  await expect(picker).toBeVisible()
  // A file the sidebar hides is still listed: it can be linked to (#62).
  await expect(picker.getByRole("button", { name: /photo/ })).toBeTruthy()

  await picker.getByLabel("Filter files").fill("idea")
  await picker.getByRole("button", { name: /Ideas/ }).click()

  // The selection became the link's text; the target is the shortest one
  // (the bare name here, as it is unique — ADR-0021).
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("rocky:Ideas")[Welcome home]')
})

test("typing [[ opens the picker only when the setting is on, and an ambiguous name gets a path-form target", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "Hello",
    "A/Ideas.typ": "= A\n",
    "Work/Ideas.typ": "= W\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()

  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("[[")

  // The habit is opt-in: by default the brackets go in as plain text and no
  // picker opens.
  await expect(source).toContainText("[[")
  await expect(
    page.getByRole("dialog", { name: "Link to a file" }),
  ).toHaveCount(0)

  // The setting is saved as it is made, and it reaches the open editor.
  await sidebar(page)
    .getByRole("button", { name: "Workspace settings" })
    .click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByLabel("Typing [[ opens the link picker").check()
  await page.keyboard.press("Escape")

  await source.focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("[[")

  const picker = page.getByRole("dialog", { name: "Link to a file" })
  await expect(picker).toBeVisible()
  await picker.getByLabel("Filter files").fill("Work")
  await picker.getByRole("button", { name: /Ideas/ }).click()

  // The name Ideas is ambiguous here, so the target is a path form rather
  // than the bare name (ADR-0021).
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("rocky:Work/Ideas")[Ideas]')
})
