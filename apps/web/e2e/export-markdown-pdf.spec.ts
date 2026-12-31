import type { Page } from "@playwright/test"

import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

declare global {
  interface Window {
    /** The pages that were given to the browser to print. */
    printed?: string[]
  }
}

const SETTINGS = JSON.stringify({ enabledPlugins: ["image", "markdown"] })

/** Opens the note, exports it, and gives the page that was to be printed. */
async function exportNote(
  page: Page,
  note: string,
  files: Record<string, string> = {},
): Promise<string> {
  await page.addInitScript(() => {
    const printed: string[] = (window.printed = [])
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes)
        for (const node of addedNodes)
          if (
            node instanceof HTMLIFrameElement &&
            node.title === "Page to print"
          )
            printed.push(node.srcdoc)
    }).observe(document, { childList: true, subtree: true })
  })
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": SETTINGS,
    "Plan.md": note,
    ...files,
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("treeitem", { name: "Plan" }).click()
  await expect(page.locator(".cm-content").first()).toBeVisible()
  await page
    .getByRole("tab", { name: "Plan.md", exact: true })
    .click({ button: "right" })
  await page.getByRole("menuitem", { name: "Export to PDF…" }).click()
  await expect
    .poll(() => page.evaluate(() => window.printed?.length), {
      timeout: 30_000,
    })
    .toBe(1)
  await expect(page.getByText(/could not be exported/)).toHaveCount(0)
  return (await page.evaluate(() => window.printed?.[0])) ?? ""
}

/** Shows the page by itself, as it is on paper. */
async function onPaper(page: Page, html: string): Promise<Page> {
  const paper = await page.context().newPage()
  await paper.emulateMedia({ media: "print" })
  await paper.setContent(html)
  return paper
}

test("a page has the note's look, light in a dark theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" })
  const html = await exportNote(
    page,
    "# Plan\n\n> [!note]- Folded\n> Inside it\n\n==🔴red== and $x^2$\n\n```mermaid\ngraph TD; A-->B\n```\n",
  )
  await expect(page.locator("html")).toHaveClass(/dark/)
  const paper = await onPaper(page, html)
  await expect(paper).toHaveTitle("Plan")
  await expect(paper.getByText("Inside it")).toBeVisible()
  await expect(paper.locator("body")).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  )
  await expect(paper.locator("h1")).toHaveCSS("font-size", "32px")
  const diagram = paper.getByRole("img", { name: "Mermaid diagram" })
  await expect(diagram).toBeVisible()
  expect(
    await diagram.evaluate((image: HTMLImageElement) => image.naturalWidth),
  ).toBeGreaterThan(0)
  const fonts = await paper.evaluate(async () => {
    await document.fonts.ready
    return [...document.fonts]
      .filter(({ status }) => status === "loaded")
      .map(({ family }) => family.replaceAll('"', ""))
  })
  expect(fonts).toContain("Geist Variable")
  expect(fonts).toContain("KaTeX_Math")
})

test("nothing in a note runs in the page", async ({ page }) => {
  const html = await exportNote(
    page,
    '<script>window.ran = parent.ran = true</script>\n\n<img src=x onerror="window.ran = parent.ran = true">\n\n[bad](javascript:alert(1))\n\n<iframe src="https://example.com"></iframe>\n',
  )
  const paper = await onPaper(page, html)
  await expect(paper.getByText("<script>window.ran")).toBeVisible()
  await expect(paper.locator("script, iframe, img, [onerror], a")).toHaveCount(
    0,
  )
  for (const each of [page, paper])
    expect(await each.evaluate(() => "ran" in window)).toBe(false)
})

test("a note of 100 pages is printed whole, with its links", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "only Chromium gives a test the PDF")
  const paragraphs = Array.from(
    { length: 1200 },
    (_, at) => `Paragraph ${at}. ${"Some words to fill the line. ".repeat(12)}`,
  )
  const html = await exportNote(
    page,
    `[first](https://example.com/first)\n\n${paragraphs.join("\n\n")}\n\n[last](https://example.com/last)\n`,
  )
  const paper = await onPaper(page, html)
  const pdf = (await paper.pdf({ preferCSSPageSize: true })).toString("latin1")
  expect(pdf.match(/\/Type\s*\/Page\b/g)?.length).toBeGreaterThan(100)
  expect(pdf).toContain("(https://example.com/first)")
  expect(pdf).toContain("(https://example.com/last)")
})
