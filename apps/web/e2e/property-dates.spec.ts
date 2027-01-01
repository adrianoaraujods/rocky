import { devices, type Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({
  enabledPlugins: ["image", "code", "markdown", "excalidraw"],
})
const KINDS = [
  { kind: "Typst", file: "Home.typ", start: "/*---\n", end: "---*/\n" },
  { kind: "Markdown", file: "Home.md", start: "---\n", end: "---\n" },
]

async function openHome(page: Page, file: string, text: string) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, [file]: text })
  // The server's journeys open the drawer in the helper.
  if (
    !process.env.ROCKY_SERVER_E2E_VAULT &&
    (page.viewportSize()?.width ?? 0) <= 640
  )
    await page.getByRole("button", { name: "Open sidebar" }).click()
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
}

const field = (page: Page, name: string) =>
  page.getByLabel(name, { exact: true })
const picker = (page: Page, name: string) =>
  page.getByRole("button", { name: `Pick a date for ${name}` })
const calendar = (page: Page) =>
  page.getByRole("dialog", { name: /^Pick a date for/ })
const day = (page: Page, iso: string) =>
  calendar(page).locator(`[data-day="${iso}"]`).getByRole("button")
/** How the browser says a colour of the theme. */
const color = (page: Page, value: string) =>
  page.evaluate((css) => {
    const probe = document.createElement("i")
    probe.style.backgroundColor = css
    document.body.append(probe)
    const { backgroundColor } = getComputedStyle(probe)
    probe.remove()
    return backgroundColor
  }, value)

// A system far from UTC on each side, in another language.
for (const [index, { kind, file, start, end }] of KINDS.entries()) {
  test.describe(`in a ${kind} note`, () => {
    test.use({
      timezoneId: index === 0 ? "Pacific/Kiritimati" : "Pacific/Pago_Pago",
      locale: "pt-BR",
    })

    test("dates are picked, timed and cleared, and only their entries change", async ({
      page,
    }) => {
      const header = (due: string, begin: string, late: string) =>
        `${start}# Plan\ndue:${due} # soon\nstart:${begin}\nlate: ${late}\nrest:  'a'\n${end}`
      const body = "Some text.\n"
      const saved = () => readBrowserVault(page, file)
      await openHome(
        page,
        file,
        header(" 2026-12-24", " '2026-12-24T14:30'", "2026-02-30") + body,
      )
      await expect(field(page, "due")).toHaveValue("2026-12-24", {
        timeout: 60_000,
      })
      await expect(field(page, "start")).toHaveValue("2026-12-24T14:30")
      await expect(field(page, "late")).toHaveValue("2026-02-30")
      await expect(picker(page, "late")).toHaveCount(0)

      // With the keyboard alone, across the end of the year.
      await picker(page, "due").focus()
      await page.keyboard.press("Enter")
      await expect(day(page, "2026-12-24")).toBeFocused()
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("ArrowRight")
      await expect(day(page, "2027-01-01")).toBeFocused()
      await page.keyboard.press("Enter")
      await expect(calendar(page)).toHaveCount(0)
      await expect(picker(page, "due")).toBeFocused()
      await expect(field(page, "due")).toHaveValue("2027-01-01")

      await picker(page, "start").click()
      await day(page, "2026-12-01").click()
      await expect
        .poll(saved)
        .toBe(header(" 2027-01-01", " '2026-12-01T14:30'", "2026-02-30") + body)

      await picker(page, "due").click()
      await calendar(page).getByLabel("Time").fill("08:15")
      await page.keyboard.press("Enter")
      await expect(calendar(page)).toHaveCount(0)
      await picker(page, "start").click()
      await calendar(page).getByRole("button", { name: "Clear" }).click()
      await expect(field(page, "start")).toHaveValue("")
      await expect(field(page, "start")).toBeFocused()
      await expect
        .poll(saved)
        .toBe(
          (header(" 2027-01-01T08:15", "", "2026-02-30") + body).replace(
            "start: \n",
            "start:\n",
          ),
        )

      // A new one.
      const iso = await page.evaluate(() =>
        // Swedish writes dates as ISO does.
        new Date().toLocaleDateString("sv-SE"),
      )
      await field(page, "New property name").fill("done")
      await expect(picker(page, "done")).toHaveCount(0)
      await field(page, "New property value").fill(iso.replace(/..$/, "15"))
      await picker(page, "done").click()
      const today = calendar(page).locator("[data-today]")
      await expect(today).toHaveAttribute("data-day", iso)
      await today.getByRole("button").click()
      await expect(field(page, "New property value")).toHaveValue(iso)
      await page.getByRole("button", { name: "Add property" }).click()
      await expect.poll(saved).toContain(`\ndone: ${iso}\n${end}`)

      // A Markdown note has no read mode.
      if (kind === "Markdown") return
      await page.getByRole("button", { name: "Read", exact: true }).click()
      await expect(field(page, "due")).toHaveAttribute("readonly")
      await expect(picker(page, "due")).toHaveCount(0)
    })

    test("a time typed in the calendar is kept when the tab closes", async ({
      page,
    }) => {
      await openHome(page, file, `${start}due: 2026-12-24\n${end}Text.\n`)
      await expect(field(page, "due")).toBeVisible({ timeout: 60_000 })
      await picker(page, "due").click()
      await calendar(page).getByLabel("Time").fill("08:15")
      await page.getByRole("button", { name: /^Close Home/ }).click()
      await expect(field(page, "due")).toHaveCount(0)
      await expect
        .poll(() => readBrowserVault(page, file))
        .toBe(`${start}due: 2026-12-24T08:15\n${end}Text.\n`)
    })
  })
}

test("a drawing's properties have the calendar, and Escape closes only that", async ({
  page,
}) => {
  const file = "Home.excalidraw"
  await openHome(
    page,
    file,
    JSON.stringify({
      type: "excalidraw",
      version: 2,
      source: "https://excalidraw.com",
      properties: { due: "2026-12-24T14:30" },
      elements: [],
      appState: {},
      files: {},
    }),
  )
  const frame = page.frameLocator('iframe[title="Drawing (Excalidraw)"]')
  await expect(frame.locator("canvas.interactive")).toBeVisible({
    timeout: 60_000,
  })
  await frame.getByTestId("main-menu-trigger").click()
  await frame.getByRole("button", { name: "Properties" }).click()
  const panel = page.getByRole("dialog", { name: "Drawing properties" })

  await picker(page, "due").click()
  await expect(day(page, "2026-12-24")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(calendar(page)).toHaveCount(0)
  await expect(panel).toBeVisible()

  const properties = async () => {
    const text = await readBrowserVault(page, file)
    // Nothing can be read of a file that is being written.
    return text
      ? (JSON.parse(text) as { properties?: unknown }).properties
      : undefined
  }
  await picker(page, "due").click()
  await day(page, "2026-12-08").click()
  await expect.poll(properties).toEqual({ due: "2026-12-08T14:30" })
  await picker(page, "due").click()
  await calendar(page).getByRole("button", { name: "Clear" }).click()
  await expect.poll(properties).toEqual({ due: null })
})

for (const colorScheme of ["light", "dark"] as const)
  test(`the picked day stands out, today and under the pointer, in the ${colorScheme} theme`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
    await page.goto("/")
    const iso = await page.evaluate(() =>
      new Date().toLocaleDateString("sv-SE"),
    )
    await openHome(page, "Home.md", `---\ndue: ${iso}\n---\nText.\n`)
    await expect(field(page, "due")).toBeVisible({ timeout: 60_000 })
    await picker(page, "due").click()
    await page.mouse.move(0, 0)
    await expect(day(page, iso)).toHaveCSS(
      "background-color",
      await color(page, "var(--primary)"),
    )
    await expect(day(page, iso)).toHaveCSS(
      "color",
      await color(page, "var(--primary-foreground)"),
    )
    await day(page, iso).hover()
    await expect(day(page, iso)).toHaveCSS(
      "background-color",
      await color(page, "color-mix(in oklab, var(--primary) 80%, transparent)"),
    )
  })

test.describe("on a phone", () => {
  const { deviceScaleFactor, isMobile, hasTouch, userAgent } =
    devices["Pixel 7"]
  test.use({
    viewport: { width: 360, height: 740 },
    deviceScaleFactor,
    isMobile,
    hasTouch,
    userAgent,
  })
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "Firefox has no mobile emulation",
  )

  for (const colorScheme of ["light", "dark"] as const)
    test(`the calendar fits and is tapped, in the ${colorScheme} theme`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme })
      await openHome(page, "Home.md", "---\ndue: 2026-12-24\n---\nText.\n")
      await expect(field(page, "due")).toBeVisible({ timeout: 60_000 })
      await picker(page, "due").tap()
      await expect(calendar(page)).toBeVisible()
      await expect(calendar(page)).toBeInViewport({ ratio: 1 })
      const target = await day(page, "2026-12-08").boundingBox()
      expect(Math.min(target?.width ?? 0, target?.height ?? 0)).toBeGreaterThan(
        39,
      )
      await expect(calendar(page)).toHaveCSS(
        "background-color",
        await color(page, "var(--popover)"),
      )
      await expect(day(page, "2026-12-24")).toHaveCSS(
        "background-color",
        await color(page, "var(--primary)"),
      )
      await day(page, "2026-12-08").tap()
      await expect
        .poll(() => readBrowserVault(page, "Home.md"))
        .toBe("---\ndue: 2026-12-08\n---\nText.\n")
    })
})
