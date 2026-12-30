import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  readBrowserVaultBytes,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Make a copy in a file's menu. The first compile loads the engine's WASM and fonts.
test.setTimeout(120_000)

/** Not UTF-8 text, nor a picture. */
const BYTES = [0x89, 0x50, 0xff, 0x00, 0x0d, 0x0a, 0xfe]

async function start(page: Page) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "markdown"],
    }),
    "Plan.md": "The plan\n",
    "Work/Dot.png": BYTES,
    "Work/Ideas.typ": "= Ideas\n",
    "Work/Other/Ideas 1.typ": "= Taken\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
}

const row = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })
const nameField = (page: Page, name: string) =>
  sidebar(page).getByRole("textbox", { name: `New name for ${name}` })

test("a copy is the same byte for byte, and its name can be typed over", async ({
  page,
}) => {
  await start(page)
  await rowAction(page, "Dot.png", "Make a copy")
  await expect(nameField(page, "Dot 1.png")).toBeFocused()
  await page.keyboard.type("Spot")
  await page.keyboard.press("Enter")

  await expect(row(page, "Spot.png")).toBeFocused()
  for (const name of ["Dot", "Spot"])
    expect([
      ...((await readBrowserVaultBytes(page, `Work/${name}.png`)) ?? []),
    ]).toEqual(BYTES)
  await expect(row(page, "Dot 1.png")).toHaveCount(0)
})

test("a note's copy has a name no other note has, and Escape keeps it", async ({
  page,
}) => {
  await start(page)
  await rowAction(page, "Ideas", "Make a copy")
  await expect(nameField(page, "Ideas 2")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(row(page, "Ideas 2")).toBeFocused()
  expect(await readBrowserVault(page, "Work/Ideas 2.typ")).toBe("= Ideas\n")
  expect(await readBrowserVault(page, "Work/Other/Ideas 1.typ")).toBe(
    "= Taken\n",
  )
})

test("the open file is copied by a command, with what was just typed", async ({
  page,
}) => {
  await start(page)
  await row(page, "Plan").click()
  await page.locator(".cm-content").click()
  await page.keyboard.press("Control+Home")
  await page.keyboard.type("Typed. ")
  await page.keyboard.press("Control+p")
  await page.keyboard.type("Make a copy")
  await page.keyboard.press("Enter")

  await expect(nameField(page, "Plan 1")).toBeFocused()
  await page.keyboard.type("Next")
  await page.keyboard.press("Enter")
  await expect(row(page, "Next")).toBeFocused()
  expect(await readBrowserVault(page, "Next.md")).toBe("Typed. The plan\n")
  // It is a file of its own: the original goes on in its tab.
  await page.locator(".cm-content").click()
  await page.keyboard.type("More. ")
  await expect.poll(() => readBrowserVault(page, "Plan.md")).toContain("More. ")
  expect(await readBrowserVault(page, "Next.md")).toBe("Typed. The plan\n")
})
