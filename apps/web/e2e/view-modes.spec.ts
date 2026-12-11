import type { Locator, Page } from "@playwright/test"

import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(90_000)
// The editor only draws what is near the viewport. A tall one holds the whole
// note, so counting frames counts every block.
test.use({ viewport: { width: 1280, height: 4000 } })

function note(page: Page): Locator {
  return page.getByRole("article", { name: "Welcome to Rocky" })
}

function frames(page: Page): Locator {
  return note(page).getByRole("figure", { name: "Rendered Typst" })
}

function viewButton(page: Page, name: string): Locator {
  return page.getByRole("group", { name: "View" }).getByRole("button", { name })
}

/** The editable source, in whichever pane shows it. */
function source(page: Page): Locator {
  return page.getByRole("textbox", { name: "Welcome to Rocky source" })
}

async function open(page: Page): Promise<number> {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  await expect(frames(page).first()).toBeVisible({ timeout: 60_000 })
  // A package the note uses can land after the first frames; wait until the
  // frame count holds still.
  let count = -1
  await expect
    .poll(
      async () => {
        const previous = count
        count = await frames(page).count()
        return count === previous
      },
      { timeout: 30_000, intervals: [500] },
    )
    .toBe(true)
  return count
}

test("the note opens in live preview", async ({ page }) => {
  await open(page)

  await expect(viewButton(page, "Live preview")).toHaveAttribute(
    "aria-pressed",
    "true",
  )
})

test("source view shows the note's source with no frames", async ({ page }) => {
  await open(page)

  await viewButton(page, "Source").click()

  await expect(viewButton(page, "Source")).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(frames(page)).toHaveCount(0)
  await expect(source(page)).toContainText("Rocky keeps your notes")
  await expect(source(page)).toContainText("*Typst*")
})

test("read view renders every block, and clicking one does not open it", async ({
  page,
}) => {
  const count = await open(page)

  await viewButton(page, "Read").click()
  await frames(page).nth(1).click()

  await expect(frames(page)).toHaveCount(count)
  await expect(note(page).locator(".cm-content")).toHaveAttribute(
    "contenteditable",
    "false",
  )
})

test("side-by-side view edits source beside a rendered preview that follows it", async ({
  page,
}) => {
  const count = await open(page)

  await viewButton(page, "Side by side").click()

  // Every frame is in the preview pane; the source pane has none.
  await expect(frames(page)).toHaveCount(count)
  await expect(source(page)).toContainText("Rocky keeps your notes")
  const sourceBox = await source(page).boundingBox()
  const previewBox = await frames(page).first().boundingBox()
  expect(sourceBox && previewBox && previewBox.x > sourceBox.x).toBe(true)

  await source(page).click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("\n\nA new paragraph.")

  await expect(frames(page)).toHaveCount(count + 1, { timeout: 30_000 })
})

test("edits made in one view are kept when switching to another", async ({
  page,
}) => {
  const count = await open(page)

  await viewButton(page, "Source").click()
  await source(page).click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("\n\nWritten in source.")

  await viewButton(page, "Read").click()
  await expect(frames(page)).toHaveCount(count + 1, { timeout: 30_000 })

  await viewButton(page, "Live preview").click()
  await expect(frames(page)).toHaveCount(count + 1)
  await frames(page).last().click()
  await expect(
    note(page).locator(".cm-line", { hasText: "Written in source." }),
  ).toBeVisible()
})
