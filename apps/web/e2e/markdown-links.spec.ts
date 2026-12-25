import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a note loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({ enabledPlugins: ["image", "code", "markdown"] })

async function open(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, ...files })
  await openBrowserVault(page)
}

async function rename(page: Page, from: string, to: string) {
  const tree = sidebar(page)
  await tree.getByRole("button", { name: `Rename ${from}` }).click()
  const input = tree.getByRole("textbox", { name: `New name for ${from}` })
  await input.fill(to)
  await input.press("Enter")
  await page
    .getByRole("dialog", { name: "Update links?" })
    .getByRole("button", { name: "Update links", exact: true })
    .click()
  await expect(
    tree.getByRole("button", { name: to, exact: true }),
  ).toBeVisible()
}

test("a rename follows links in properties and footnotes, and says which it could not update", async ({
  page,
}) => {
  await open(page, {
    "Rome.md": "# Rome\n",
    "Italy.md": "---\naliases: [Rome]\n---\n",
    "Trip.md":
      '---\nup:  "[[Rome]]" # where\n---\nAna went^[[[Rome]]] to [it](Rome.md).\n',
  })
  const trip = () => readBrowserVault(page, "Trip.md")

  await rename(page, "Rome", "Roma")
  await expect
    .poll(trip)
    .toBe(
      '---\nup:  "[[Roma]]" # where\n---\nAna went^[[[Roma]]] to [it](Roma.md).\n',
    )

  // A wikilink cannot hold a name that ends with a bracket.
  await rename(page, "Roma", "Roma [1]")
  await expect(
    page.getByText(
      /Links to Roma could not all be updated: .*2 links.*Trip\.md/,
    ),
  ).toBeVisible()
  expect(await trip()).toBe(
    '---\nup:  "[[Roma]]" # where\n---\nAna went^[[[Roma]]] to [it](Roma%20%5B1%5D.md).\n',
  )
})

test("the address of a tag in HTML opens its note and follows a rename", async ({
  page,
}) => {
  const text =
    '<div>\n```\n</div>\n\n<a href="Rome.md">there</a> <a href="https://x.example/Rome.md">web</a>\n\n| a |\n|---|\n| <!-- [[Rome]] --> |\n'
  await open(page, { "Rome.md": "# Rome\n", "Trip.md": text })
  const tree = sidebar(page)

  await tree.getByRole("button", { name: "Trip", exact: true }).click()
  const note = page.getByRole("tabpanel")
  await expect(note.locator("td a")).toHaveText("Rome")
  const address = note.getByRole("link", { name: "./Rome.md", exact: true })
  await expect(address).toHaveAttribute("data-link-state", "resolved")

  await rename(page, "Rome", "Roma")
  await expect
    .poll(() => readBrowserVault(page, "Trip.md"))
    .toBe(
      text.replace('"Rome.md"', '"Roma.md"').replace("[[Rome]]", "[[Roma]]"),
    )
  await note.getByRole("link", { name: "./Roma.md", exact: true }).click()
  await expect(
    page.getByRole("tab", { name: "Roma.md", exact: true, selected: true }),
  ).toBeVisible()
})

test("a carriage return alone breaks a line, is found by a heading link, and stays on disk", async ({
  page,
}) => {
  const text = "# T\n\r###### 1\rFirst.\r\r###### Two: b\rSecond.\n"
  await open(page, { "Verses.md": text, "Home.md": "![[Verses#two b]]\n" })
  const tree = sidebar(page)

  await tree.getByRole("button", { name: "Home", exact: true }).click()
  const embed = page.locator(".rocky-embedded-note")
  await expect(embed).toContainText("Second.")
  await expect(embed).not.toContainText("First.")

  await tree.getByRole("button", { name: "Verses", exact: true }).click()
  const line = page
    .getByRole("tabpanel")
    .locator(".cm-line")
    .filter({ hasText: /^First\.$/ })
  await expect(line).toBeVisible()
  await line.click()
  await page.keyboard.press("End")
  await page.keyboard.type(" Third.")
  await expect
    .poll(() => readBrowserVault(page, "Verses.md"))
    .toBe(text.replace("First.", "First. Third."))
})
