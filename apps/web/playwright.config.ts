import { defineConfig, devices } from "@playwright/test"

// ROCKY_E2E_PORT lets parallel checkouts run their own preview server.
const port = Number(process.env.ROCKY_E2E_PORT ?? 4173)

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  // Tests tagged @network reach the live Typst Universe registry. CI skips
  // them; every other test runs against a stubbed registry (e2e/fixtures.ts).
  grepInvert: process.env.CI ? /@network/ : undefined,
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
    command: `pnpm exec vite preview --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
  },
})
