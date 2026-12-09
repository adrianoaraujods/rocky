import { defineConfig, devices } from "@playwright/test"

import { password, port, vault } from "./e2e/server.ts"

// The journeys against `rocky-server` (built by `test:e2e`), serving the web
// build in apps/web/dist and a vault seeded fresh in e2e/serve.ts.
export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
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
