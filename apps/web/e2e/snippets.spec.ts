import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

test.setTimeout(120_000)

test("CSS snippets toggle live and cssclasses follow the visible note", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({ snippets: [] }),
    ".rocky/snippets/accent.css": `
      body { background-color: rgb(255, 0, 0); }
      [data-note-editor].research { outline: 5px solid rgb(0, 128, 0); }
    `,
    "Ideas.typ": "/*---\ncssclasses: [research, wide]\n---*/\n= Ideas\n",
    "Plain.typ": "= Plain\n",
  })
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "Ideas", exact: true })
    .click()
  const ideas = page.getByRole("article", { name: "Ideas" })
  await expect(ideas).toHaveClass(/research/)
  await expect(ideas).toHaveClass(/wide/)

  // Classes belong to the note view, not to the app or the next note shown.
  await sidebar(page)
    .getByRole("button", { name: "Plain", exact: true })
    .click()
  const plain = page.getByRole("article", { name: "Plain" })
  await expect(plain).not.toHaveClass(/research/)
  await expect(plain).not.toHaveClass(/wide/)

  await sidebar(page)
    .getByRole("button", { name: "Workspace settings" })
    .click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  const toggle = settings.getByLabel("accent.css")
  const originalBackground = await page
    .locator("body")
    .evaluate((body) => getComputedStyle(body).backgroundColor)
  await expect(toggle).not.toBeChecked()
  await toggle.check()

  const injected = page.locator('style[data-rocky-snippet="accent.css"]')
  await expect(injected).toBeAttached()
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    "rgb(255, 0, 0)",
  )
  // The unlayered snippet follows every app stylesheet, so no !important is
  // needed to beat Tailwind's layered body rule.
  await expect
    .poll(() =>
      injected.evaluate((style) =>
        [...document.head.querySelectorAll('link[rel="stylesheet"]')].every(
          (app) =>
            (app.compareDocumentPosition(style) &
              Node.DOCUMENT_POSITION_FOLLOWING) !==
            0,
        ),
      ),
    )
    .toBe(true)
  await expect
    .poll(async () =>
      JSON.parse(
        (await readBrowserVault(page, ".rocky/settings.json")) ?? "{}",
      ),
    )
    .toMatchObject({ snippets: ["accent.css"] })

  await page.keyboard.press("Escape")
  await sidebar(page)
    .getByRole("button", { name: "Ideas", exact: true })
    .click()
  await expect(ideas).toHaveCSS("outline-width", "5px")

  await sidebar(page)
    .getByRole("button", { name: "Workspace settings" })
    .click()
  await toggle.uncheck()
  await expect(injected).toHaveCount(0)
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    originalBackground,
  )
  await toggle.check()
  await expect
    .poll(async () =>
      JSON.parse(
        (await readBrowserVault(page, ".rocky/settings.json")) ?? "{}",
      ),
    )
    .toMatchObject({ snippets: ["accent.css"] })
  await page.keyboard.press("Escape")
  await page.reload()
  await openBrowserVault(page)
  await expect(
    page.locator('style[data-rocky-snippet="accent.css"]'),
  ).toBeAttached()
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    "rgb(255, 0, 0)",
  )
})
