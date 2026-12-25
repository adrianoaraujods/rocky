import type { Page } from "@playwright/test"

import {
  expandTree,
  newFile,
  openBrowserVault,
  openVaultButton,
  reachStartPage,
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
  await expandTree(page)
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
  await page.getByRole("button", { name: "Workspace settings" }).click()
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

  await newFile(page, "Typst note")
  await enterName(page, "Typst note name", "IDEAS")
  await expect(tree.getByRole("alert")).toContainText(
    "this vault's settings require note names to be unique",
  )
  await tree.getByRole("textbox", { name: "Typst note name" }).press("Escape")
  expect(await readBrowserVault(page, "IDEAS.typ")).toBeNull()

  // The setting survives reopening the vault.
  await page.reload()
  await openBrowserVault(page)
  await expandTree(page)
  await page.getByRole("button", { name: "Workspace settings" }).click()
  await expect(
    page
      .getByRole("dialog", { name: "Workspace settings" })
      .getByLabel("Don't allow"),
  ).toBeChecked()
})

test("the settings dialog fits a small window, keeps its header, and gives focus back", async ({
  page,
}) => {
  await page.goto("/")
  await openBrowserVault(page)
  const button = page.getByRole("button", { name: "Workspace settings" })
  await button.click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  // Once it has finished growing in.
  await expect
    .poll(() => settings.evaluate((dialog) => dialog.getAnimations().length))
    .toBe(0)
  const size = await settings.boundingBox()
  await settings.getByRole("tab", { name: "General" }).focus()
  await page.keyboard.press("ArrowRight")
  await expect(
    settings.getByRole("textbox", { name: "Left sidebar" }),
  ).toBeVisible()
  await page.keyboard.press("ArrowRight")
  const last = settings.getByRole("switch", {
    name: "Allow third-party plugins",
  })
  await last.scrollIntoViewIfNeeded()
  // One size whatever the tab, with the way out always in view.
  expect(await settings.boundingBox()).toEqual(size)
  const close = settings.getByRole("button", { name: /^Close/ })
  await expect(close).toBeInViewport({ ratio: 1 })

  await page.setViewportSize({ width: 340, height: 400 })
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport({ ratio: 1 })
  await expect(close).toBeInViewport({ ratio: 1 })
  await expect(settings.getByRole("tab", { name: "General" })).toBeInViewport()
  expect(
    await settings.evaluate(
      (dialog) =>
        [...dialog.querySelectorAll("*")].filter(
          (element) =>
            element.getBoundingClientRect().right >
            dialog.getBoundingClientRect().right,
        ).length,
    ),
  ).toBe(0)
  await page.setViewportSize({ width: 1280, height: 720 })

  await page.keyboard.press("Escape")
  await expect(settings).toHaveCount(0)
  await expect(button).toBeFocused()
})

test("settings opened from the command palette give focus back to the editor", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Home.typ": "Welcome home" })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("Control+p")
  await expect(page.getByLabel("Filter commands")).toBeFocused()
  await page.keyboard.type("workspace settings")
  await page.keyboard.press("Enter")
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await expect(settings).toBeVisible()
  await expect(
    page.getByRole("dialog", { name: "Command palette" }),
  ).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(settings).toHaveCount(0)
  await expect(source).toBeFocused()
})

test("dialogs opened with a pointer move only when motion is welcome", async ({
  page,
}) => {
  await page.goto("/")
  await openBrowserVault(page)
  /** The properties that animate, and for how long, as the dialog opens. */
  const motion = async () => {
    await page.evaluate(() => {
      const seen: string[] = []
      Object.assign(window, { seen })
      document.addEventListener("transitionrun", (event) => {
        if ((event.target as Element).getAttribute("role") === "dialog") {
          seen.push(event.propertyName)
        }
      })
    })
    await page.getByRole("button", { name: "Workspace settings" }).click()
    const dialog = page.getByRole("dialog", { name: "Workspace settings" })
    await expect(dialog).toHaveCSS("opacity", "1")
    await expect(dialog).toHaveCSS("transition-duration", "0.16s")
    await dialog.getByRole("button", { name: /^Close/ }).click()
    await expect(dialog).toHaveCount(0)
    return page.evaluate(() => [
      ...new Set((window as unknown as { seen: string[] }).seen),
    ])
  }
  expect((await motion()).toSorted()).toEqual(["opacity", "scale"])
  await page.emulateMedia({ reducedMotion: "reduce" })
  expect(await motion()).toEqual(["opacity"])
})

test("a button gives way under the pointer, but not when motion is unwelcome", async ({
  page,
}) => {
  await page.goto("/")
  await reachStartPage(page)
  const button = page.getByRole("button", { name: openVaultButton })
  await button.hover()
  await page.mouse.down()
  await expect(button).toHaveCSS("scale", "0.97")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(button).toHaveCSS("scale", "none")
})
