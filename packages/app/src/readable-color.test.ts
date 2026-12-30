import { expect, it } from "vitest"

import { checkedColor, readableOn } from "./readable-color.ts"

it("keeps a colour that can be read, and changes one that cannot", () => {
  expect(readableOn("#ffffff", "#cc0000")).toBe("#cc0000")
  expect(readableOn("#ffffff", "#ffffff")).toBe("#666666")
  expect(readableOn("#27272a", "#000080")).not.toBe("#000080")
  expect(readableOn("#ffff00")).toBe("#000000")
  expect(readableOn("#000080", "#000000")).toBe("#999999")
})

it("takes nothing but a colour", () => {
  expect(checkedColor("#FFEE00")).toBe("#ffee00")
  expect(checkedColor("red;background:url(https://a.example)")).toBeUndefined()
  expect(readableOn("url(x)", "var(--a)")).toBe("#000000")
})
