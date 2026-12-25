import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const examples = resolve(import.meta.dirname, "../../../examples/plugins")

/** An example plugin's files, placed in the vault's `.rocky/plugins/<id>/`. */
function plugin(
  example: string,
  id = example,
  edit: (manifest: Record<string, unknown>) => void = () => {},
): Record<string, string> {
  const folder = resolve(examples, example)
  const manifest = JSON.parse(
    readFileSync(resolve(folder, "rocky-plugin.json"), "utf8"),
  )
  manifest.id = id
  manifest.name = id === example ? manifest.name : id
  if (manifest.contributes.tools) {
    manifest.contributes.tools[0].id = id
    manifest.contributes.tools[0].name = manifest.name
  }
  edit(manifest)
  const files: Record<string, string> = {
    [`.rocky/plugins/${id}/rocky-plugin.json`]: JSON.stringify(manifest),
  }
  for (const name of ["index.html", "app.js", "style.css"]) {
    try {
      files[`.rocky/plugins/${id}/${name}`] = readFileSync(
        resolve(folder, name),
        "utf8",
      )
    } catch {
      // The declarative example has no page.
    }
  }
  return files
}

async function pluginsTab(page: Page) {
  await page.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByRole("tab", { name: "Plugins" }).click()
  return settings
}

test("a vault's plugins stay off until it allows them, then each is turned on one by one", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "notes.txt": "the secret list",
    "info/readme.nfo": "an nfo",
    ...plugin("vault-peek"),
    ...plugin("nfo-viewer"),
  })
  await openBrowserVault(page)
  await expandTree(page)

  // Restricted mode: nothing of the vault's plugins shows.
  await expect(page.getByRole("tab", { name: "Vault peek" })).toHaveCount(0)
  await expect(page.locator('iframe[title="Vault peek"]')).toHaveCount(0)
  const settings = await pluginsTab(page)
  const allow = settings.getByRole("switch", {
    name: "Allow third-party plugins",
  })
  await expect(allow).not.toBeChecked()
  await expect(settings.getByText("Vault peek")).toHaveCount(0)

  await allow.check()
  // Each plugin is listed off, with its tier and permissions.
  const peek = settings.getByRole("switch", { name: "Vault peek" })
  await expect(peek).not.toBeChecked()
  await expect(settings).toContainText("Tier: sandboxed-ui")
  await expect(settings).toContainText("Tier: declarative")
  await expect(
    settings.getByRole("listitem").filter({ hasText: "Vault peek" }),
  ).toContainText("files in this vault")
  await expect(page.locator('iframe[title="Vault peek"]')).toHaveCount(0)
  await expect
    .poll(async () =>
      JSON.parse(
        (await readBrowserVault(page, ".rocky/settings.json")) ?? "{}",
      ),
    )
    .toMatchObject({ allowThirdPartyPlugins: true })

  // The declarative plugin maps `.nfo` to the code view and adds a command.
  await settings.getByRole("switch", { name: "NFO viewer" }).check()
  await peek.check()
  await page.keyboard.press("Escape")
  await sidebar(page)
    .getByRole("button", { name: "readme.nfo", exact: true })
    .click()
  await expect(page.locator("[data-code-editor] .cm-content")).toContainText(
    "an nfo",
  )
  await page.keyboard.press("Control+p")
  await expect(
    page.getByRole("button", { name: /Find a file \(NFO viewer\)/ }),
  ).toBeVisible()
  await page.keyboard.press("Escape")

  // The sandboxed-ui plugin shows a tab in a frame and reads a vault file
  // because its manifest declares vault:read.
  await expect(page.getByRole("tab", { name: "Vault peek" })).toBeVisible()
  const frame = page.frameLocator('iframe[title="Vault peek"]')
  await frame.getByRole("button", { name: "Read" }).click()
  await expect(frame.locator("#result")).toHaveText("the secret list")
})

test("a frame reads the vault only with vault:read, and cannot reach the app or Tauri", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "notes.txt": "the secret list",
    ".rocky/settings.json": JSON.stringify({
      allowThirdPartyPlugins: true,
      enabledPlugins: ["image", "code", "vault-peek", "blind"],
    }),
    ...plugin("vault-peek"),
    // The same plugin without the permission.
    ...plugin("vault-peek", "blind", (manifest) => {
      manifest.permissions = []
    }),
  })
  await openBrowserVault(page)

  // A synced vault arrives with its plugins allowed and on.
  await expect(page.getByRole("tab", { name: "Vault peek" })).toBeVisible()
  await expect(page.getByRole("tab", { name: "blind" })).toBeVisible()

  const blind = page.frameLocator('iframe[title="blind"]')
  await blind.getByRole("button", { name: "Read" }).click()
  await expect(blind.locator("#result")).toContainText("permission-denied")
  await expect(blind.locator("#result")).toContainText("vault:read")
  await expect(blind.locator("#result")).not.toContainText("secret")

  await page.getByRole("tab", { name: "Vault peek" }).click()
  const frame = page.frameLocator('iframe[title="Vault peek"]')
  await frame.getByRole("button", { name: "Read" }).click()
  await expect(frame.locator("#result")).toHaveText("the secret list")

  // The frame tries to reach the page around it, Tauri's IPC, its storage and
  // the network: it gets none of them.
  await frame.getByRole("button", { name: "Probe isolation" }).click()
  const probe = frame.locator("#probe-result")
  await expect(probe).toContainText("parent document")
  const outcome = JSON.parse((await probe.textContent()) ?? "{}")
  expect(outcome["parent document"]).toMatch(/^blocked/)
  expect(outcome["write to the parent page"]).toMatch(/^blocked/)
  expect(outcome["Tauri IPC of the top window"]).toMatch(/^blocked/)
  expect(outcome["Tauri IPC of this frame"]).toBe("undefined")
  expect(outcome["local storage"]).toMatch(/^blocked/)
  expect(outcome.cookies).toMatch(/^blocked/)
  expect(outcome["fetch another site"]).toMatch(/^blocked/)
  expect(await page.evaluate(() => document.body.dataset.pwned)).toBeUndefined()

  // Turning a plugin off takes its tab away; taking the vault's leave away
  // takes them all.
  const settings = await pluginsTab(page)
  await settings.getByRole("switch", { name: "blind" }).uncheck()
  await expect(page.getByRole("tab", { name: "blind" })).toHaveCount(0)
  await settings
    .getByRole("switch", { name: "Allow third-party plugins" })
    .uncheck()
  await expect(page.getByRole("tab", { name: "Vault peek" })).toHaveCount(0)
  await expect(page.locator("iframe")).toHaveCount(0)
})
