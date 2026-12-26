import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({ enabledPlugins: ["image", "code", "markdown"] })
const OTHERS = {
  ".rocky/settings.json": ON,
  "Ideas.typ": `= Ideas\n\n${"Some ideas.\n\n".repeat(60)}= Next\n\nThe end.\n`,
  "Rome, Italy.typ": "= Rome\n",
  "A/Dup.typ": "= One\n",
  "B/Dup.typ": "= Two\n",
  "Work/Work.typ": "= Work\n",
  "Archive/Old.typ": "= Old\n",
}
const KINDS = [
  { kind: "Typst", file: "Home.typ", start: "/*---\n", end: "---*/\n" },
  { kind: "Markdown", file: "Home.md", start: "---\n", end: "---\n" },
]

async function openHome(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, { ...OTHERS, ...files })
  await openBrowserVault(page)
  await showHome(page)
}

async function showHome(page: Page) {
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  await expect(properties(page)).toBeVisible({ timeout: 60_000 })
}

const properties = (page: Page) =>
  page.getByRole("region", { name: "Properties" })
const field = (page: Page, name: string) =>
  properties(page).getByRole("textbox", { name, exact: true })
const link = (page: Page, name: string) =>
  properties(page).getByRole("link", { name, exact: true })

for (const { kind, file, start, end } of KINDS) {
  test(`links in the properties of a ${kind} note show where they are and are followed`, async ({
    page,
  }) => {
    const yaml = [
      'up: "see [[Ideas#Next|the next one]] or [[Dup]]"',
      'related: ["[[Ideas]]", plain, "[[Nowhere]]"]',
      "parents: [/Work, Archive, Gone]",
      "site: https://x.example/a.",
      "list: [[Ideas]]",
    ].join("\n")
    await openHome(page, { [file]: `${start}${yaml}\n${end}Text.\n` })
    const panel = properties(page)

    await expect(panel).toContainText("see the next one or Dup")
    await expect(panel).toContainText("Ideas, plain, Nowhere")
    await expect(panel).toContainText("Work, Archive, Gone")
    const state = "data-link-state"
    await expect(link(page, "the next one")).toHaveAttribute(state, "resolved")
    await expect(link(page, "Ideas")).toHaveAttribute(state, "resolved")
    await expect(link(page, "Dup")).toHaveAttribute(state, "ambiguous")
    await expect(link(page, "Nowhere")).toHaveAttribute(state, "missing")
    await expect(link(page, "/Work")).toHaveAttribute(state, "resolved")
    await expect(link(page, "Gone")).toHaveAttribute(state, "missing")
    // A folder without a note has nothing to open.
    await expect(link(page, "Archive")).toHaveCount(0)
    // Without quotes it is a list in a list, and no link.
    await expect(field(page, "list")).toHaveValue('[["Ideas"]]')
    await expect(link(page, "https://x.example/a")).toHaveAttribute(
      "href",
      "https://x.example/a",
    )
    await expect(panel.getByRole("link")).toHaveCount(7)

    await link(page, "Nowhere").click()
    await expect(
      page.getByText('Nothing in the vault matches "Nowhere"'),
    ).toBeVisible()
    await link(page, "Dup").click()
    await expect(
      page.getByRole("button", { name: "A/Dup.typ", exact: true }),
    ).toBeVisible()

    const ideas = page.getByRole("article", { name: "Ideas", exact: true })
    for (const ask of [
      { modifiers: ["Control"] },
      { button: "middle" },
    ] satisfies Parameters<Locator["click"]>[0][]) {
      await link(page, "Ideas").click(ask)
      await expect(ideas).toBeVisible({ timeout: 60_000 })
      // Home is still there, in the same panel: it opened in a new tab.
      await expect(page.getByRole("region", { name: /^Panel / })).toHaveCount(1)
      await page.getByRole("button", { name: "Close Ideas" }).click()
      await expect(panel).toBeVisible()
    }
    await link(page, "/Work").click()
    await expect(
      page.getByRole("article", { name: "Work", exact: true }),
    ).toBeVisible({ timeout: 60_000 })
  })

  test(`a link to a heading in the properties of a ${kind} note goes there`, async ({
    page,
  }) => {
    await openHome(page, {
      [file]: `${start}up: "[[Ideas#Next]]"\n${end}Text.\n`,
    })
    await link(page, "Ideas > Next").click()
    const ideas = page.getByRole("article", { name: "Ideas", exact: true })
    await expect(
      ideas.getByRole("figure", { name: "Rendered Typst" }).last(),
    ).toBeInViewport({ timeout: 60_000 })
  })

  test(`a click beside a link edits the property of a ${kind} note, and [[ picks a note`, async ({
    page,
  }) => {
    const yaml =
      '# mine\nup:   "[[Ideas]]"   # above\nparents: [ Work ]\nplaces:\n  - Rome, Italy\nstatus: draft\n'
    await openHome(page, { [file]: `${start}${yaml}${end}Text.\n` })

    // Beside the link the field is text, brackets and all.
    const up = field(page, "up")
    const box = await up.boundingBox()
    if (!box) throw new Error("The property has no box")
    const rowsBefore = await field(page, "status").boundingBox()
    await page.mouse.click(box.x + box.width - 12, box.y + box.height / 2)
    await expect(up).toBeFocused()
    await expect(up).toHaveValue("[[Ideas]]")
    expect(await field(page, "status").boundingBox()).toEqual(rowsBefore)

    // The keyboard reaches the link, the field after it, and goes back.
    await page.keyboard.press("Shift+Tab")
    await expect(link(page, "Ideas")).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(up).toBeFocused()

    await page.keyboard.press("End")
    await page.keyboard.type(" and [[")
    const picker = page.getByRole("dialog", { name: "Link to a file" })
    await picker.getByLabel("Filter files").fill("rome")
    await picker.getByRole("button", { name: /^Rome/ }).click()
    const headings = page.getByRole("dialog", { name: /^Link to a heading/ })
    await headings.getByRole("button", { name: "Whole note" }).click()
    await expect(up).toBeFocused()
    const picked = kind === "Typst" ? "Rome, Italy" : "Rome, Italy.typ"
    await expect(up).toHaveValue(`[[Ideas]] and [[${picked}]]`)

    // Dismissed, the brackets stay to be written by hand.
    await page.keyboard.type("; [[")
    await expect(picker).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(picker).toHaveCount(0)
    await expect(up).toBeFocused()
    await page.keyboard.type("Dup]]")
    await page.keyboard.press("Enter")

    // `parents` holds names, and a comma in one does not part it.
    const parents = field(page, "parents")
    await parents.focus()
    await page.keyboard.press("End")
    await page.keyboard.type(", [[")
    await picker.getByLabel("Filter files").fill("rome")
    await picker.getByRole("button", { name: /^Rome/ }).click()
    await expect(parents).toBeFocused()

    const text = `${start}# mine\nup:   "[[Ideas]] and [[${picked}]]; [[Dup]]"   # above\nparents: [ Work, "${picked}" ]\nplaces:\n  - Rome, Italy\nstatus: draft\n${end}Text.\n`
    await expect.poll(() => readBrowserVault(page, file)).toBe(text)
    await page.keyboard.press("Tab")
    await expect(link(page, picked)).toHaveCount(2)

    // A new property can start with a link, which YAML needs in quotes.
    await field(page, "New property name").fill("next")
    await field(page, "New property value").focus()
    await page.keyboard.type("[[")
    await picker.getByLabel("Filter files").fill("old")
    await picker.getByRole("button", { name: /^Old/ }).click()
    await headings.getByRole("button", { name: "Whole note" }).click()
    await expect(field(page, "New property value")).toBeFocused()
    await page.keyboard.press("Enter")
    const old = kind === "Typst" ? "Old" : "Old.typ"
    await expect(link(page, old)).toHaveAttribute("data-link-state", "resolved")
    await expect
      .poll(() => readBrowserVault(page, file))
      .toMatch(new RegExp(`\nnext: (["'])\\[\\[${old}\\]\\]\\1\n`))
  })
}

test("a link in the properties of a Typst note is a backlink and follows a rename", async ({
  page,
}) => {
  await openHome(page, {
    "Den.typ": "= Den\n",
    "Home.typ": '/*---\nup:  "[[Den]]" # where\n---*/\nIn the text, [[Den]].\n',
  })
  await expect(link(page, "Den")).toHaveAttribute("data-link-state", "resolved")
  await link(page, "Den").click()
  await page.getByRole("tab", { name: "Backlinks" }).click()
  await expect(
    page
      .getByRole("region", { name: "Backlinks" })
      .getByRole("button", { name: "Home", exact: true }),
  ).toBeVisible({ timeout: 60_000 })

  await page.getByRole("tab", { name: "Files" }).click()
  await showHome(page)
  const tree = sidebar(page)
  await tree.getByRole("button", { name: "Rename Den" }).click()
  const name = tree.getByRole("textbox", { name: "New name for Den" })
  await name.fill("New")
  await name.press("Enter")
  await page
    .getByRole("dialog", { name: "Update links?" })
    .getByRole("button", { name: "Update links", exact: true })
    .click()
  await expect(link(page, "New")).toHaveAttribute("data-link-state", "resolved")
  expect(await readBrowserVault(page, "Home.typ")).toBe(
    '/*---\nup:  "[[New]]" # where\n---*/\nIn the text, [[Den]].\n',
  )
})

test("an edit is kept when a link is followed right after it, and a heading a wikilink cannot hold is refused", async ({
  page,
}) => {
  await openHome(page, {
    "Home.md": '---\nstatus: a\nup: "[[Ideas]]"\n---\nText.\n',
    "Odd.typ": "= Pros | Cons\n",
  })
  const up = field(page, "up")
  await up.focus()
  await page.keyboard.press("End")
  await page.keyboard.type(" [[")
  const picker = page.getByRole("dialog", { name: "Link to a file" })
  await picker.getByLabel("Filter files").fill("odd")
  await picker.getByRole("button", { name: /^Odd/ }).click()
  await page
    .getByRole("dialog", { name: /^Link to a heading/ })
    .getByRole("button", { name: /Pros/ })
    .click()
  await expect(page.getByText(/cannot be read as a wikilink/)).toBeVisible()
  await expect(up).toHaveValue("[[Ideas]] [[")
  await page.keyboard.press("Escape")

  await field(page, "status").fill("ab")
  await link(page, "Ideas").click()
  await expect(
    page.getByRole("article", { name: "Ideas", exact: true }),
  ).toBeVisible({ timeout: 60_000 })
  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toContain("status: ab\n")
})

test("links in properties work while the panel cannot be edited", async ({
  page,
}) => {
  await openHome(page, {
    "Home.typ": '/*---\ntitle: 2024\nup: "[[Ideas]]"\n---*/\nText.\n',
    "Plan.typ": '/*---\nup: "[[Ideas]]"\n---*/\nText.\n',
  })
  // A title that is no text locks the panel.
  await expect(field(page, "up")).toHaveAttribute("readonly")
  await link(page, "Ideas").click()
  const ideas = page.getByRole("article", { name: "Ideas", exact: true })
  await expect(ideas).toBeVisible({ timeout: 60_000 })

  await sidebar(page).getByRole("button", { name: "Plan", exact: true }).click()
  const plan = page.getByRole("article", { name: "Plan", exact: true })
  await plan.getByRole("button", { name: "Read", exact: true }).click()
  await expect(field(page, "up")).toHaveAttribute("readonly")
  // The keyboard follows it too.
  await link(page, "Ideas").focus()
  await page.keyboard.press("Enter")
  await expect(ideas).toBeVisible({ timeout: 60_000 })
})
