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

  // Ideas has a heading, so a heading step follows (#63); its first entry
  // links to the whole note.
  const headingStep = page.getByRole("dialog", {
    name: "Link to a heading in Ideas",
  })
  await expect(headingStep).toBeVisible()
  await headingStep.getByRole("button", { name: "Whole note" }).click()

  // The selection became the link's text; the target is the shortest one
  // (the bare name here, as it is unique — ADR-0021).
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("Ideas")[Welcome home]')
})

test("the picker links to a heading, in its label form when it has one", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "Welcome home",
    "Ideas.typ": "= Intro <intro>\n= Details\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()

  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("Control+k")

  const picker = page.getByRole("dialog", { name: "Link to a file" })
  await expect(picker).toBeVisible()
  await picker.getByLabel("Filter files").fill("idea")
  await picker.getByRole("button", { name: /Ideas/ }).click()

  // The heading step lists the note's headings (#63).
  const headingStep = page.getByRole("dialog", {
    name: "Link to a heading in Ideas",
  })
  await expect(headingStep).toBeVisible()
  await headingStep.getByRole("button", { name: /Intro/ }).click()

  // The fragment is the heading's label, not its text (#63); with no
  // selection, the link text is the note's name.
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("Ideas#intro")[Ideas]')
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

  // Work/Ideas has a heading, so a heading step follows (#63); its first
  // entry links to the whole note.
  const headingStep = page.getByRole("dialog", {
    name: "Link to a heading in Ideas",
  })
  await expect(headingStep).toBeVisible()
  await headingStep.getByRole("button", { name: "Whole note" }).click()

  // The name Ideas is ambiguous here, so the target is a path form rather
  // than the bare name (ADR-0021).
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("Work/Ideas")[Ideas]')
})

test("the link picker works from the keyboard alone, heading included", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "Welcome home",
    "Ideas.typ": "= Intro <intro>\n= Details\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("Control+k")
  await expect(page.getByLabel("Filter files")).toBeFocused()
  await page.keyboard.type("idea")
  await page.keyboard.press("Enter")
  await expect(page.getByLabel("Filter headings")).toBeFocused()
  // Enter takes the heading that matches, not the whole note above it.
  await page.keyboard.type("intro")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("Ideas#intro")')
})
