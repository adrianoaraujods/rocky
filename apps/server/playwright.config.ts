import { defineConfig, devices } from "@playwright/test"

import { password, port, vault } from "./e2e/server.ts"

// The web specs' helpers see this and use the server's vault folder instead
// of OPFS. Workers inherit it from this config process.
process.env.ROCKY_SERVER_E2E_VAULT = vault

// The sign-in journey and the same M1/M2 journeys as apps/web, against
// `rocky-server` (built by `test:e2e`), serving apps/web/dist. Browser-only
// storage/folder picking and the M0 editor journeys stay in apps/web.
export default defineConfig({
  testDir: "..",
  testMatch: ["server/e2e/**/*.spec.ts", "web/e2e/**/*.spec.ts"],
  testIgnore: [
    "**/web/e2e/export.spec.ts",
    "**/web/e2e/folder-vault.spec.ts",
    "**/web/e2e/language-help.spec.ts",
    "**/web/e2e/live-preview.spec.ts",
    "**/web/e2e/packages.spec.ts",
    "**/web/e2e/sample-note.spec.ts",
    "**/web/e2e/smoke.spec.ts",
    "**/web/e2e/touch.spec.ts",
    "**/web/e2e/vault.spec.ts",
    "**/web/e2e/view-modes.spec.ts",
  ],
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // Every journey uses the one vault the server was started with. The web
  // specs' automatic fixture resets it, so files cannot run concurrently.
  workers: 1,
  reporter: process.env.CI
    ? [["github"], ["list"], ["html", { open: "never" }]]
    : "list",
  use: {
    baseURL: `http://localhost:${port}`,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
  webServer: {
    command: "node e2e/serve.ts",
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    env: {
      ROCKY_VAULT: vault,
      ROCKY_PASSWORD: password,
      ROCKY_ADDR: `127.0.0.1:${port}`,
      // Plain HTTP on localhost: no HTTPS proxy in front.
      ROCKY_SECURE_COOKIE: "false",
    },
  },
})
