import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** A note whose second heading starts far below the fold. */
function longNote(): string {
  return [
    "= Top",
    "",
    ...Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`),
    "",
    "= Target",
    "",
    "After the jump.",
    "",
  ].join("\n")
}

test("the Outline tool lists the focused note's headings and jumps to them", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Long.typ": longNote() })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Long", exact: true }).click()
  await expect(
    page.getByRole("article", { name: "Long", exact: true }),
  ).toBeVisible({ timeout: 60_000 })
  // The editor mounts once the engine is configured; a jump needs it.
  await expect(
    page
      .getByRole("article", { name: "Long", exact: true })
      .locator(".cm-editor"),
  ).toBeVisible({ timeout: 60_000 })

  // The tool is a tab in the sidebar's tool rail; picking it lists the
  // focused note's headings.
  await page.getByRole("tab", { name: "Outline" }).click()
  const tool = page.getByRole("region", { name: "Outline" })
  await expect(tool.getByRole("button", { name: "Top" })).toBeVisible()
  await expect(tool.getByRole("button", { name: "Target" })).toBeVisible()

  // Jumping to the heading below the fold scrolls it into view, as
  // following a link to a heading does.
  await tool.getByRole("button", { name: "Target" }).click()
  await expect(
    page.locator(".cm-line", { hasText: "Target" }).last(),
  ).toBeInViewport()

  // The heading the caret is under is marked, and follows the caret.
  await expect(tool.getByRole("button", { name: "Target" })).toHaveAttribute(
    "aria-current",
    "location",
  )
  await page.keyboard.press("Control+Home")
  await expect(tool.getByRole("button", { name: "Top" })).toHaveAttribute(
    "aria-current",
    "location",
  )

  // A heading typed in the note joins the list once it is saved.
  await page.keyboard.type("= Before\n\n")
  await expect(tool.getByRole("button", { name: "Before" })).toBeVisible()
})

/** An open sidebar with these tools in one panel, as a layout saves it. */
const tools = (...ids: string[]) => ({
  collapsed: false,
  panels: [
    {
      tabs: ids.map((toolId) => ({ type: "tool", toolId, permanent: true })),
    },
  ],
})

test("a layout saved when the tool was called Contents keeps the Outline in its place", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: { panels: [] },
      sidebars: {
        left: tools("files", "search"),
        right: tools("toc", "backlinks"),
      },
    }),
  })
  await openBrowserVault(page)

  await expect(
    page
      .getByRole("region", { name: "Right sidebar panel", exact: true })
      .getByRole("tab"),
  ).toHaveText(["Outline", "Backlinks"])
})
