import type { Locator, Page } from "@playwright/test"

import {
  newFile,
  openBrowserVault,
  reachStartPage,
  readBrowserVault,
  removeBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { splitWithTab } from "./tab-drag.ts"

// An open note is drawn again when a file it shows changes, however it does.

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const enabled = (...plugins: string[]) => ({
  ".rocky/settings.json": JSON.stringify({ enabledPlugins: plugins }),
})

const square = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="${color}"/></svg>\n`

const bibliography = (title: string) =>
  `@book{key, title = {${title}}, author = {Ana Lima}, year = {2020}}\n`

const openFile = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true }).click()

/** Opens a file in a panel of its own, beside the note that shows. */
async function openBeside(page: Page, name: string, tab = name): Promise<void> {
  await openFile(page, name)
  await splitWithTab(page, tab)
}

const note = (page: Page, name: string) =>
  page.getByRole("article", { name, exact: true })

const frames = (article: Locator) =>
  article.getByRole("figure", { name: "Rendered Typst" })

const errors = (article: Locator) => article.locator(".cm-lint-marker-error")

/** Opens the Typst note Home, and waits for its frames and no error. */
async function openHome(page: Page, count = 1): Promise<Locator> {
  await openBrowserVault(page)
  await openFile(page, "Home")
  const home = note(page, "Home")
  await expect(frames(home)).toHaveCount(count, { timeout: 60_000 })
  await expect(errors(home)).toHaveCount(0)
  return home
}

/** Opens Home, which cannot be drawn while a file it reads is missing. */
async function openBrokenHome(page: Page): Promise<Locator> {
  await openBrowserVault(page)
  await openFile(page, "Home")
  const home = note(page, "Home")
  await expect(errors(home)).not.toHaveCount(0, { timeout: 60_000 })
  return home
}

async function expectDrawn(home: Locator) {
  await expect(errors(home)).toHaveCount(0)
  await expect(frames(home)).toHaveCount(1)
}

test("every kind of file a Typst note reads redraws it when another program changes it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": [
      '#csv("data/table.csv").flatten().join(" ")',
      '#json("/data/values.json").name',
      '#import "Library.typ": greet\n#greet("you")',
      '#image("logo.svg")',
      '@key #bibliography("refs.bib")',
      // Named in no way that the text alone tells.
      '#for name in ("one", "two") { read("data/" + name + ".txt") }',
    ].join("\n\n"),
    "data/table.csv": "a,b\n",
    "data/values.json": '{ "name": "First" }',
    "Library.typ": "#let greet(name) = [Hello, #name!]\n",
    "logo.svg": square("red"),
    "refs.bib": bibliography("Before"),
    "data/one.txt": "one",
    "data/two.txt": "two",
  })
  const home = await openHome(page, 6)
  const drawn = () =>
    frames(home).evaluateAll((all) => all.map((frame) => frame.innerHTML))

  const changes: [string, string][] = [
    ["data/table.csv", "a,b,c\n"],
    ["data/values.json", '{ "name": "Second" }'],
    ["Library.typ", "#let greet(name) = [Goodbye, #name!]\n"],
    ["logo.svg", square("blue")],
    ["refs.bib", bibliography("After all")],
    ["data/two.txt", "three"],
  ]
  for (const [index, [path, text]] of changes.entries()) {
    const before = (await drawn())[index]
    await seedBrowserVault(page, { [path]: text })
    await expect
      .poll(async () => (await drawn())[index], { message: path })
      .not.toBe(before)
    await expect(errors(home)).toHaveCount(0)
  }
})

test("a JSON file edited in its text tab redraws the note that reads it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ...enabled("code"),
    "Home.typ": '#json("Data.json").name\n',
    "Data.json": '{ "name": "First" }\n',
  })
  const home = await openHome(page)
  await openBeside(page, "Data.json")
  await expectDrawn(home)
  const before = await frames(home).innerHTML()

  // With keys: text filled in at once can come before the editor has seen that
  // the old text is selected, and then both stay.
  await page.locator("[data-code-editor] .cm-content").press("ControlOrMeta+a")
  await page.keyboard.insertText('{ "name": "Second" }\n')

  await expect.poll(() => frames(home).innerHTML()).not.toBe(before)
})

test("a CSV file edited as a spreadsheet redraws the notes that read it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ...enabled("spreadsheet"),
    "Home.typ": '#csv("Data.csv").flatten().join(" ")\n',
    "Data.csv": "a,b\nc,d\n",
  })
  const home = await openHome(page)
  await openFile(page, "Data.csv")
  const canvas = page
    .frameLocator('iframe[title="Spreadsheet (Univer)"]')
    .locator("[id^=univer-sheet-main-canvas]")
  // It takes the focus as it loads, which ends a drag.
  await canvas.waitFor()
  await splitWithTab(page, "Data.csv")
  await expectDrawn(home)
  const before = await frames(home).innerHTML()

  await canvas.waitFor()
  await canvas.click({ position: { x: 90, y: 32 } })
  await page.keyboard.type("777")
  await page.keyboard.press("Enter")

  await expect.poll(() => readBrowserVault(page, "Data.csv")).toContain("777")
  await expect.poll(() => frames(home).innerHTML()).not.toBe(before)
})

test("a note is redrawn beside its source too", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#include "Part.typ"\n',
    "Part.typ": "Before the edit.\n",
  })
  const home = await openHome(page)
  await home.getByRole("button", { name: "Side by side" }).click()
  await expect(frames(home)).toHaveCount(1)
  const before = await frames(home).innerHTML()

  await seedBrowserVault(page, { "Part.typ": "After the edit.\n" })

  await expect.poll(() => frames(home).innerHTML()).not.toBe(before)
})

test("a missing file redraws the note once another program makes it, and once it is gone again", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#csv("data/table.csv").flatten().join(" ")\n',
  })
  const home = await openBrokenHome(page)

  await seedBrowserVault(page, { "data/table.csv": "a,b\n" })
  await expectDrawn(home)

  await removeBrowserVault(page, "data/table.csv")
  await expect(errors(home)).not.toHaveCount(0)
})

test("a file made, trashed, restored and renamed in Rocky redraws the note that names it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#include "Parts/Part.typ"\n',
    "Other.typ": "Another note.\n",
    "Parts/Keep.typ": "Kept.\n",
  })
  const home = await openBrokenHome(page)
  await openBeside(page, "Other")

  // Made: empty, so there is no error and nothing to draw.
  await sidebar(page)
    .getByRole("button", { name: "Parts", exact: true })
    .click()
  await newFile(page, "Typst note")
  const field = sidebar(page).getByRole("textbox", { name: "Typst note name" })
  await field.fill("Part")
  await field.press("Enter")
  await expect(errors(home)).toHaveCount(0)

  // The folder it is in goes to the trash, and comes back.
  await rowAction(page, "Parts", "Delete")
  await expect(errors(home)).not.toHaveCount(0)
  await page.getByRole("button", { name: "Trash", exact: true }).click()
  await page.getByRole("button", { name: "Restore Parts", exact: true }).click()
  await page.getByRole("button", { name: "Close Trash" }).click()
  await expect(errors(home)).toHaveCount(0)

  // Another file takes its name.
  await rowAction(page, "Part", "Delete")
  await expect(errors(home)).not.toHaveCount(0)
  await rowAction(page, "Keep", "Rename")
  const rename = sidebar(page).getByRole("textbox")
  await rename.fill("Part")
  await rename.press("Enter")
  await expectDrawn(home)
})

test("a Markdown note shows a picture and a note again as they change", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ...enabled("image", "code", "markdown"),
    "Home.md": "![[logo.svg]]\n\n![[Part]]\n\n![[Later.svg]]\n",
    "logo.svg": square("red"),
    "Part.md": "Before the edit.\n",
  })
  await openBrowserVault(page)
  await openFile(page, "Home")
  const picture = page.locator(".rocky-markdown-embed img")
  await expect(picture).toHaveCount(1)
  const embedded = page.locator(".rocky-embedded-note")
  await expect(embedded).toContainText("Before the edit.")
  const shown = await picture.getAttribute("src")

  await seedBrowserVault(page, { "logo.svg": square("blue") })
  await expect.poll(() => picture.getAttribute("src")).not.toBe(shown)

  await seedBrowserVault(page, { "Later.svg": square("green") })
  await expect(picture).toHaveCount(2)

  // Edited in Rocky, beside it.
  await openBeside(page, "Part", "Part.md")
  await page
    .getByRole("tabpanel", { name: "Part.md" })
    .locator(".cm-content")
    .fill("After the edit.\n")
  await expect(embedded).toContainText("After the edit.")
})

test("a note that computes the path of a file another one names is redrawn too", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#read("data/one.txt")\n',
    "Other.typ": '#read("data/" + "one" + ".txt")\n',
    "data/one.txt": "one",
  })
  const home = await openHome(page)
  // The engine has the file by now.
  await openBeside(page, "Other")
  const other = note(page, "Other")
  await expect(frames(other)).toHaveCount(1)
  const before = await frames(other).innerHTML()

  await seedBrowserVault(page, { "data/one.txt": "one, two" })
  await expect.poll(() => frames(home).innerHTML()).not.toBe(before)
  await expect.poll(() => frames(other).innerHTML()).not.toBe(before)
})

test("an open picture is shown again when another program changes it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ...enabled("image"),
    "logo.svg": square("red"),
  })
  await openBrowserVault(page)
  await openFile(page, "logo.svg")
  const picture = page.getByRole("img", { name: "logo.svg" })
  await expect(picture).toBeVisible()
  await expect(page.getByText("12 × 12")).toBeVisible()

  await seedBrowserVault(page, {
    "logo.svg": square("blue").replaceAll("12", "24"),
  })
  await expect(page.getByText("24 × 24")).toBeVisible()
  await expect(picture).toBeVisible()
})

test("what a plugin's tool writes in an open note joins the edits made in it", async ({
  page,
}) => {
  const id = "stamper"
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["markdown", id],
      allowThirdPartyPlugins: true,
    }),
    [`.rocky/plugins/${id}/rocky-plugin.json`]: JSON.stringify({
      id,
      name: "Stamper",
      version: "1.0.0",
      apiVersion: 1,
      platforms: ["desktop", "web", "android"],
      tier: "sandboxed-ui",
      permissions: ["vault:read", "vault:write"],
      contributes: {
        documentTypes: [],
        tools: [{ id, name: "Stamper", defaultEdge: "right", view: "frame" }],
      },
    }),
    // What is typed after it read the notes may be saved before it writes.
    [`.rocky/plugins/${id}/index.html`]: `<button hidden>Stamp</button><script>
      const paths = ["Home.typ", "Plan.md"]
      const button = document.querySelector("button")
      Promise.all(paths.map((path) => rocky.vault.read(path))).then((texts) => {
        button.hidden = false
        button.addEventListener("click", () => {
          paths.forEach((path, at) =>
            rocky.vault.write(path, texts[at].replace("First line.", "Stamped.")))
        })
      })
    </script>`,
    "Home.typ": "First line.\n\nLast line.\n",
    "Plan.md": "First line.\n\nLast line.\n",
  })
  await openHome(page, 2)
  await openBeside(page, "Plan", "Plan.md")
  const plan = page
    .getByRole("tabpanel", { name: "Plan.md" })
    .locator(".cm-content")
  await plan.click()
  await page.keyboard.press("ControlOrMeta+End")
  const stamp = page
    .frameLocator('iframe[title="Stamper"]')
    .getByRole("button", { name: "Stamp" })
  await expect(stamp).toBeVisible()
  await page.keyboard.type("Typed.")
  await stamp.click()

  const both = "Stamped.\n\nLast line.\nTyped."
  await expect.poll(() => readBrowserVault(page, "Plan.md")).toBe(both)
  await expect(plan).toContainText("Stamped.")

  // The Typst note has it too, so its next save keeps it.
  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("Typed.")
  await expect.poll(() => readBrowserVault(page, "Home.typ")).toBe(both)
})

test("a note that uses the vault's Welcome.typ does not get the welcome page", async ({
  page,
}) => {
  await page.goto("/")
  await reachStartPage(page)
  // The page the app starts with is drawn before the vault opens.
  await expect(
    page.getByRole("figure", { name: "Rendered Typst" }),
  ).not.toHaveCount(0, { timeout: 60_000 })
  await seedBrowserVault(page, {
    "Home.typ": '#import "Welcome.typ": word\n#word\n',
    "Welcome.typ": "#let word = [Hello]\n",
  })
  await openHome(page)
})
