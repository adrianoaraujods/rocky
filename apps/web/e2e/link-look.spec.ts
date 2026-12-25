import type { Locator, Page } from "@playwright/test"

import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({ enabledPlugins: ["image", "code", "markdown"] })
const LONG = `a link with ${"many words ".repeat(40)}`.trim()
const PICTURE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>'
const FILES = {
  ".rocky/settings.json": ON,
  "Ideas.md": "# Ideas\n",
  "Plan.md": "# Plan\n",
  "A/Dup.md": "# One\n",
  "B/Dup.md": "# Two\n",
  "picture.svg": PICTURE,
}
const TYPST = [
  '#link("Ideas")[to ideas], #link("https://x.example")[the web], #link("/picture.svg")[a file].',
  "",
  '#link("Dup")[to dup] and #link("Nowhere")[to nowhere].',
  "",
  `#link("Plan")[${LONG} and *bold* ones].`,
  "",
  '#link("/A/Dup.md", image("/picture.svg", width: 40pt))',
  "",
].join("\n")
const MARKDOWN = [
  "[to ideas](Ideas.md), [the web](https://x.example), [a file](picture.svg).",
  "",
  "[[Dup]] and [[Nowhere]].",
  "",
  `[${LONG}](Plan.md).`,
  "",
  "## About [heads](/A/Dup.md)",
  "",
  "![[picture.svg]]",
  "",
].join("\n")

async function open(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, { ...FILES, ...files })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  return page.getByRole("tabpanel").filter({ visible: true })
}

/** A CSS colour as the browser paints it. */
function painted(page: Page, color: string) {
  return page.evaluate((value) => {
    const context = document.createElement("canvas").getContext("2d")
    if (!context) throw new Error("No canvas")
    context.fillStyle = value
    context.fillRect(0, 0, 1, 1)
    return [...context.getImageData(0, 0, 1, 1).data].join(" ")
  }, color)
}

/** The colour of one of the app's tokens, as it is painted. */
async function token(page: Page, name: string) {
  const color = await page.evaluate((property) => {
    const probe = document.body.appendChild(document.createElement("span"))
    probe.style.color = `var(${property})`
    const value = getComputedStyle(probe).color
    probe.remove()
    return value
  }, name)
  return painted(page, color)
}

/** The colours a link's text is drawn in. */
async function textColors(page: Page, link: Locator) {
  const colors = await link.evaluate((element) => {
    const glyphs = [...element.querySelectorAll("use")]
    return glyphs.length > 0
      ? glyphs.map((glyph) => getComputedStyle(glyph).fill)
      : [getComputedStyle(element).color]
  })
  const all = await Promise.all(
    [...new Set(colors)].map((color) => painted(page, color)),
  )
  return [...new Set(all)]
}

/** How a link is underlined: `none`, `solid`, `dashed`, or `some` of it. */
function underline(link: Locator) {
  return link.evaluate((element) => {
    if (!(element instanceof SVGElement)) {
      const style = getComputedStyle(element)
      return style.textDecorationLine === "none"
        ? "none"
        : style.textDecorationStyle
    }
    const lines = [...element.querySelectorAll("line")].map((line) =>
      getComputedStyle(line),
    )
    const shown = lines.filter(({ visibility }) => visibility === "visible")
    if (shown.length === 0) return "none"
    if (shown.length < lines.length) return "some"
    return shown.every((line) => line.strokeDasharray === "none")
      ? "solid"
      : "dashed"
  })
}

for (const scheme of ["light", "dark"] as const) {
  for (const [kind, file, text] of [
    ["Typst", "Home.typ", TYPST],
    ["Markdown", "Home.md", MARKDOWN],
  ] as const) {
    test(`links in a ${kind} note are text in the primary colour, in the ${scheme} theme`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme })
      const note = await open(page, { [file]: text })
      const links = note.getByRole("link")
      const primary = await token(page, "--primary")
      await expect(links.first()).toHaveAttribute(
        "data-link-state",
        "resolved",
        { timeout: 60_000 },
      )

      // Note, web and file links.
      for (const index of [0, 1, 2]) {
        const link = links.nth(index)
        expect(await textColors(page, link)).toEqual([primary])
        expect(await underline(link)).toBe("none")
        await link.hover()
        expect(await underline(link)).toBe("solid")
      }
      await page.mouse.move(0, 0)
      expect(await underline(links.nth(2))).toBe("none")

      const ambiguous = links.nth(3)
      await expect(ambiguous).toHaveAttribute("data-link-state", "ambiguous")
      expect(await textColors(page, ambiguous)).toEqual([
        await token(page, "--warning"),
      ])
      expect(await underline(ambiguous)).toBe("dashed")
      const missing = links.nth(4)
      await expect(missing).toHaveAttribute("data-link-state", "missing")
      expect(await textColors(page, missing)).toEqual([
        await token(page, "--destructive"),
      ])
      expect(await underline(missing)).toBe("dashed")
    })
  }
}

test("a Typst link that wraps is one link, underlined on every line by the mouse and the keyboard", async ({
  page,
}) => {
  const note = await open(page, { "Home.typ": TYPST })
  const link = note.getByRole("link", { name: "Plan", exact: true })
  await expect(link).toHaveCount(1, { timeout: 60_000 })
  const lines = link.locator("line")
  const rows = () =>
    lines.evaluateAll(
      (all) =>
        new Set(all.map((line) => Math.round(line.getBoundingClientRect().y)))
          .size,
    )
  expect(await rows()).toBeGreaterThan(2)

  // Over the last piece of it.
  await lines.last().evaluate((line) => line.scrollIntoView())
  const last = await link.locator("rect").last().boundingBox()
  if (!last) throw new Error("The link is not on screen")
  await page.mouse.move(last.x + 4, last.y + last.height / 2)
  await expect.poll(() => underline(link)).toBe("solid")
  await page.mouse.move(0, 0)
  await expect.poll(() => underline(link)).toBe("none")

  await note.getByRole("button", { name: "Read", exact: true }).click()
  const read = note.getByRole("link", { name: "Plan", exact: true })
  await expect(read).toBeVisible()
  await page.keyboard.press("Tab")
  await read.focus()
  await expect.poll(() => underline(read)).toBe("solid")
})

test("two links side by side to the same note stay two links", async ({
  page,
}) => {
  const note = await open(page, {
    "Home.typ": '#link("Ideas")[one] and #link("Ideas")[two]\n',
  })
  const links = note.getByRole("link", { name: "Ideas", exact: true })
  await expect(links).toHaveCount(2, { timeout: 60_000 })
  await links.first().hover()
  expect(await underline(links.first())).toBe("solid")
  expect(await underline(links.last())).toBe("none")
})

test("a link around a picture is never underlined", async ({ page }) => {
  const note = await open(page, { "Home.typ": TYPST, "Other.md": MARKDOWN })
  const picture = note.getByRole("link", { name: "/A/Dup.md", exact: true })
  await expect(picture).toBeVisible({ timeout: 60_000 })
  await picture.hover()
  expect(await underline(picture)).toBe("none")

  await sidebar(page)
    .getByRole("button", { name: "Other", exact: true })
    .click()
  const image = page.getByRole("link").filter({ has: page.locator("img") })
  await expect(image).toBeVisible({ timeout: 60_000 })
  await image.hover()
  expect(await underline(image)).toBe("none")
})

function font(element: Element) {
  const { fontFamily, fontSize, fontWeight } = getComputedStyle(element)
  return { fontFamily, fontSize, fontWeight }
}

test("a link keeps the size and weight of the heading or bold text around it", async ({
  page,
}) => {
  const note = await open(page, {
    "Home.md":
      "## About [heads](Ideas.md)\n\n**Bold [too](Plan.md)**\n\n***[First](Ideas.md)* strong**\n",
  })
  for (const [name, around] of [
    ["heads", "About"],
    ["too", "Bold"],
    ["First", "strong"],
  ]) {
    const link = note.getByRole("link").filter({ hasText: name })
    await expect(link).toBeVisible()
    expect(await link.evaluate(font)).toEqual(
      await note.getByText(around).last().evaluate(font),
    )
  }
})

test("a show rule in a Typst note changes the look of its links", async ({
  page,
}) => {
  const note = await open(page, {
    "Home.typ":
      '#show link: set text(fill: rgb("#0a7d32"))\n\nTo #link("Ideas")[ideas].\n',
  })
  const link = note.getByRole("link", { name: "Ideas", exact: true })
  await expect(link).toHaveAttribute("data-link-state", "resolved", {
    timeout: 60_000,
  })
  expect(await textColors(page, link)).toEqual([await painted(page, "#0a7d32")])
  await link.hover()
  const stroke = await link
    .locator("line")
    .evaluate((line) => getComputedStyle(line).stroke)
  expect(await painted(page, stroke)).toBe(await painted(page, "#0a7d32"))
})

test("the text of a link is in the primary colour in source too", async ({
  page,
}) => {
  const note = await open(page, {
    "Home.typ": 'To #link("Ideas")[my ideas].\n',
    "Other.md": "To [my plan](Plan.md).\n",
  })
  await note.getByRole("button", { name: "Source", exact: true }).click()
  const primary = await token(page, "--primary")
  const lookOf = (text: string) =>
    page
      .getByText(text, { exact: true })
      .filter({ visible: true })
      .last()
      .evaluate((element) => {
        const { color, textDecorationLine } = getComputedStyle(element)
        return { color, textDecorationLine }
      })
  await expect(page.getByText("my ideas", { exact: true })).toBeVisible({
    timeout: 60_000,
  })
  const typst = await lookOf("my ideas")
  expect(await painted(page, typst.color)).toBe(primary)
  expect(typst.textDecorationLine).toBe("none")

  await sidebar(page)
    .getByRole("button", { name: "Other", exact: true })
    .click()
  await page
    .getByRole("button", { name: "Source", exact: true })
    .filter({ visible: true })
    .last()
    .click()
  await expect(page.getByText("my plan", { exact: true })).toBeVisible()
  const markdown = await lookOf("my plan")
  expect(await painted(page, markdown.color)).toBe(primary)
  expect(markdown.textDecorationLine).toBe("none")
})
