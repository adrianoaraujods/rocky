import { expect, it, vi } from "vitest"

import { createTauriPagePrinter, type Invoke } from "./tauri.ts"

const on = (userAgent: string, invoke = vi.fn<() => Promise<unknown>>()) =>
  createTauriPagePrinter(invoke as unknown as Invoke, { userAgent })

it("prints by the way each system's web engine has", () => {
  expect(on("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBeTypeOf(
    "function",
  )
  expect(on("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/140.0")).toBe(
    "dialog",
  )
  expect(on("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBeUndefined()
  expect(on("Mozilla/5.0 (Linux; Android 15; Pixel 9)")).toBeUndefined()
})
