import { expect, test } from "@playwright/test"

test("the app shell loads and switches theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")

  await expect(page).toHaveTitle("Rocky")
  await expect(page.getByRole("main")).toBeVisible()
  const html = page.locator("html")
  await expect(html).not.toHaveClass(/\bdark\b/)
  const background = () =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  const lightBackground = await background()

  await page.getByRole("button", { name: "Switch to dark theme" }).click()
  await expect(html).toHaveClass(/\bdark\b/)
  expect(await background()).not.toBe(lightBackground)

  await page.getByRole("button", { name: "Switch to light theme" }).click()
  await expect(html).not.toHaveClass(/\bdark\b/)
})

test("the app shell follows a dark OS preference", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/")

  await expect(page.locator("html")).toHaveClass(/\bdark\b/)
})
