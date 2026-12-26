import { expect, it } from "vitest"

import { relativePath } from "./paths.ts"

it.each([
  ["Costs.xlsx", "Ideas.md", "Ideas.md"],
  ["Costs.xlsx", "Notes/Ideas.md", "Notes/Ideas.md"],
  ["Money/Costs.xlsx", "Money/Ideas.md", "Ideas.md"],
  ["Money/2026/Costs.xlsx", "Money/Notes/Ideas.md", "../Notes/Ideas.md"],
  ["Money/Costs.xlsx", "Ideas.md", "../Ideas.md"],
  ["Ideas/Costs.xlsx", "Ideas", "../Ideas"],
  ["", "Notes/Ideas.md", "Notes/Ideas.md"],
])("from %j, %j is %j", (from, path, relative) => {
  expect(relativePath(from, path)).toBe(relative)
})
