import { createHash } from "node:crypto"
import type { BrowserContext, Page } from "@playwright/test"

import { DICTIONARIES } from "../../../packages/spelling/src/dictionaries.ts"
import {
  openBrowserVault,
  openKept,
  readBrowserVault,
  rowAction,
  seedBrowserVault,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Misspelled words are underlined (issue #150), corrected from the note's menu
// and added to the vault's own words (issue #163). The first compile loads the
// engine's WASM and fonts.
test.setTimeout(120_000)

const WORDS: Record<string, string[]> = {
  "en-US": ["the", "note", "has", "a", "word", "don't", "well-known"],
  "pt-BR": ["a", "nota", "não", "tem", "d'água"],
}

/**
 * Serves small dictionaries in place of the real ones. The app takes only the
 * files it knows the hashes of, so its worker is given those of the small ones.
 */
async function serveDictionaries(context: BrowserContext) {
  const network = { online: true, requested: 0 }
  const hashes = new Map<string, string>()
  for (const { id, aff, dic } of DICTIONARIES) {
    const words = WORDS[id] ?? ["x"]
    const files = [
      [aff, "SET UTF-8\n"],
      [dic, `${words.length}\n${words.join("\n")}\n`],
    ] as const
    for (const [{ url, sha256 }, body] of files) {
      hashes.set(sha256, createHash("sha256").update(body).digest("hex"))
      await context.route(url, (route) => {
        network.requested++
        return network.online
          ? route.fulfill({
              body,
              headers: { "access-control-allow-origin": "*" },
            })
          : route.abort("internetdisconnected")
      })
    }
  }
  await context.route(/\/assets\/worker-[^/]*\.js$/, async (route) => {
    const response = await route.fetch()
    let body = await response.text()
    for (const [real, small] of hashes) body = body.replace(real, small)
    await route.fulfill({ response, body })
  })
  return network
}

async function choose(page: Page, language: string, on: boolean) {
  await page.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByRole("checkbox", { name: language }).setChecked(on)
  await page.keyboard.press("Escape")
  await expect(settings).toBeHidden()
}

const underlined = (page: Page) => page.locator(".cm-misspelled")
const ENGLISH = "English (United States)"
const PORTUGUESE = "Portuguese (Brazil)"

async function open(page: Page, files: Record<string, string>, note: string) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": '{ "enabledPlugins": ["markdown"] }',
    ...files,
  })
  await openBrowserVault(page)
  await openKept(page, note)
}

test("a Markdown note's wrong words are underlined, in the languages chosen", async ({
  page,
  context,
}) => {
  const network = await serveDictionaries(context)
  const text =
    "The note don't has a wrod, `cdoe` nor [word](targt.md).\n\nA nota não tem d'água.\n\n| note | tabel |\n|---|---|\n| a | word |\n"
  await open(page, { "Note.md": text }, "Note")
  await expect(page.locator(".cm-content")).toContainText("wrod")
  await expect(underlined(page)).toHaveCount(0)
  expect(network.requested).toBe(0)

  await choose(page, ENGLISH, true)
  await expect(underlined(page)).toHaveText([
    "wrod",
    "nor",
    "nota",
    "não",
    "tem",
    "d'água",
  ])
  await choose(page, PORTUGUESE, true)
  await expect(underlined(page)).toHaveText(["wrod", "nor"])
  await choose(page, PORTUGUESE, false)
  await expect(underlined(page)).toHaveCount(6)

  // Typing: the word counts once it is finished.
  await page.locator(".cm-line", { hasText: "nota" }).click()
  await page.keyboard.press("End")
  await page.keyboard.type(" wrogn")
  await expect(underlined(page)).toHaveCount(6)
  await page.keyboard.type(" ")
  await expect(underlined(page)).toHaveCount(7)

  // A table's cell, while it is written.
  await page.getByRole("columnheader", { name: "tabel" }).click()
  await expect(underlined(page)).toHaveCount(8)
  await page.keyboard.press("Escape")

  // The languages are the vault's, the dictionaries the device's.
  await expect
    .poll(async () =>
      JSON.parse(
        (await readBrowserVault(page, ".rocky/settings.json")) || "{}",
      ),
    )
    .toMatchObject({ "spelling.languages": ["en-US"] })
  const requested = network.requested
  await page.reload()
  await expect(underlined(page)).toHaveCount(7)
  expect(network.requested).toBe(requested)

  await choose(page, ENGLISH, false)
  await expect(underlined(page)).toHaveCount(0)
})

test("a Typst note's prose is checked, and its code is not", async ({
  page,
  context,
}) => {
  await serveDictionaries(context)
  await open(
    page,
    {
      "Note.typ":
        'The *note* has a wrod.\n#let naem = "valeu"\n#link("https://exampel.com")[A wrogn word] $alhpa$ // commnet\n',
    },
    "Note",
  )
  await choose(page, ENGLISH, true)
  await page.getByRole("button", { name: "Source", exact: true }).click()
  await expect(underlined(page)).toHaveText(["wrod", "wrogn"])
})

test("without a network the language stays on, and Rocky says so", async ({
  page,
  context,
}) => {
  const network = await serveDictionaries(context)
  network.online = false
  await open(page, { "Note.md": "The wrod.\n" }, "Note")
  await choose(page, ENGLISH, true)
  const notice = page.getByText(/Spelling is not checked.*no connection/)
  await expect(notice).toBeVisible()
  await expect(underlined(page)).toHaveCount(0)

  network.online = true
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(underlined(page)).toHaveText(["wrod"])
  await expect(notice).toBeHidden()
})

const menuItems = (page: Page) =>
  page.getByRole("menu", { name: "Writing" }).getByRole("menuitem")

test("a suggestion takes the place of the word, in its formatting", async ({
  page,
  context,
}) => {
  await serveDictionaries(context)
  await open(
    page,
    { "Note.md": "The **wrod** has.\n\n| a |\n|---|\n| hsa |\n" },
    "Note",
  )
  await choose(page, ENGLISH, true)
  await expect(underlined(page)).toHaveText(["wrod"])
  const saved = () => readBrowserVault(page, "Note.md")

  await underlined(page).click({ button: "right" })
  await expect(menuItems(page).first()).toHaveText("word")
  await expect(
    menuItems(page).filter({ hasText: "Add to dictionary" }),
  ).toBeVisible()
  await menuItems(page).first().click()
  await expect.poll(saved).toContain("The **word** has.")
  await expect(underlined(page)).toHaveCount(0)
  await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(saved).toContain("The **wrod** has.")

  // A right word has the usual menu.
  await page
    .getByText("has.")
    .click({ button: "right", position: { x: 5, y: 8 } })
  await expect(page.getByRole("menu", { name: "Writing" })).toBeVisible()
  await expect(
    menuItems(page).filter({ hasText: "Add to dictionary" }),
  ).toHaveCount(0)
  await page.keyboard.press("Escape")

  // In a table, below what the table has.
  await page.getByRole("cell", { name: "hsa" }).click()
  const inCell = page.getByRole("table").locator(".cm-misspelled")
  await expect(inCell).toHaveText("hsa")
  await inCell.click({ button: "right" })
  await page.getByRole("menuitem", { name: "has", exact: true }).click()
  await expect.poll(saved).toContain("| has |")
})

test("words added are right in every note, and follow the vault's file", async ({
  page,
  context,
}) => {
  await serveDictionaries(context)
  await open(
    page,
    {
      "Note.md": "The rockyish wrod.\n",
      "Other.typ": "Rockyish has a wrod\n",
      ".rocky/dictionary.txt": "zed\n",
    },
    "Note",
  )
  await choose(page, ENGLISH, true)
  await rowAction(page, "Other", "Open to the right")
  // Every editor there is, with the block of the Typst note being written.
  await page.locator(".cm-content").nth(1).click()
  await page.getByRole("button", { name: "Source", exact: true }).last().click()
  await expect(underlined(page)).toHaveText([
    "rockyish",
    "wrod",
    "Rockyish",
    "wrod",
  ])

  await underlined(page).first().click({ button: "right" })
  await menuItems(page).filter({ hasText: "Add to dictionary" }).click()
  await expect(underlined(page)).toHaveText(["wrod", "wrod"])
  const words = () => readBrowserVault(page, ".rocky/dictionary.txt")
  await expect.poll(words).toBe("rockyish\nzed\n")

  // Another program edits the file.
  await seedBrowserVault(page, { ".rocky/dictionary.txt": "wrod\nzed\n" })
  await expect(underlined(page)).toHaveText(["rockyish", "Rockyish"])

  await page.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  const list = settings.getByRole("list", { name: "Your words" })
  await expect(list.getByRole("listitem")).toHaveText([/^wrod/, /^zed/])
  await settings.getByRole("button", { name: "Remove wrod" }).click()
  await settings.getByRole("textbox", { name: "Word to add" }).fill("Rockyish")
  await page.keyboard.press("Enter")
  await expect(list.getByRole("listitem")).toHaveText([/^Rockyish/, /^zed/])
  await page.keyboard.press("Escape")
  // One with a capital is right only as it is written.
  await expect(underlined(page)).toHaveText(["rockyish", "wrod", "wrod"])
  expect(await words()).toBe("Rockyish\nzed\n")
})
