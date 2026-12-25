import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  removeBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { splitWithTab } from "./tab-drag.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

function panel(page: Page, number: number): Locator {
  return page.getByRole("region", { name: `Panel ${number}`, exact: true })
}

async function openNote(page: Page, name: string): Promise<void> {
  await sidebar(page).getByRole("button", { name, exact: true }).click()
}

test("a reopened vault gets its panels and tabs back; a deleted note's tab is dropped", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Alpha.typ": "= Alpha\n",
    "Beta.typ": "= Beta\n",
    "Gamma.typ": "= Gamma\n",
  })
  await openBrowserVault(page)
  // Closing the profile dialog saved the default settings.
  const settings = await readBrowserVault(page, ".rocky/settings.json")

  // Alpha and Beta share the first panel; Gamma sits in a split panel.
  await openNote(page, "Alpha")
  await openNote(page, "Beta")
  await openNote(page, "Gamma")
  await splitWithTab(page, "Gamma")
  await expect(panel(page, 2).getByRole("tab")).toHaveText(["Gamma"])

  // The layout is saved in its own file; the settings file is left alone.
  await expect
    .poll(async () => {
      const saved = await readBrowserVault(page, ".rocky/layout.json")
      return saved && JSON.parse(saved).main.panels.length
    })
    .toBe(2)
  expect(await readBrowserVault(page, ".rocky/settings.json")).toBe(settings)

  // Beta is deleted from outside while the app is closed.
  await removeBrowserVault(page, "Beta.typ")
  await page.reload()
  await openBrowserVault(page)

  await expect(panel(page, 1).getByRole("tab")).toHaveText(["Alpha"])
  await expect(panel(page, 2).getByRole("tab")).toHaveText(["Gamma"])
  await expect(
    panel(page, 2).getByRole("tab", { name: "Gamma" }),
  ).toHaveAttribute("aria-selected", "true")
  expect(await readBrowserVault(page, ".rocky/settings.json")).toBe(settings)
})

test("a vault with a saved layout but no settings offers the profile before it can be used", async ({
  page,
}) => {
  // The vault's worker answers in turn, so a busy one is slow to say whether
  // there are settings.
  await page.addInitScript(() => {
    const { postMessage } = Worker.prototype
    Worker.prototype.postMessage = function (
      message: unknown,
      ...rest: unknown[]
    ) {
      const send = () => Reflect.apply(postMessage, this, [message, ...rest])
      if (JSON.stringify(message)?.includes('"hasSettings"'))
        setTimeout(send, 400)
      else send()
    }
  })
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas\n",
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: { panels: [{ tabs: [{ type: "note", path: "Ideas.typ" }] }] },
      sidebars: {
        bottom: {
          collapsed: false,
          panels: [
            { tabs: [{ type: "tool", toolId: "search", permanent: true }] },
          ],
        },
      },
    }),
  })
  // Closes the offer, which hides all that is behind it while it is open.
  await openBrowserVault(page)
  await page.waitForTimeout(1500)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(
    page.getByRole("region", { name: "Bottom sidebar panel" }),
  ).toBeVisible()
})
