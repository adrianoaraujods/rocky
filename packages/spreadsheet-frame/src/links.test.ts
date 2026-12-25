import { describe, expect, it } from "vitest"

import {
  addressLink,
  csvLinkIn,
  hyperlinkTo,
  leadsTo,
  typedBrackets,
  withoutLink,
  wikilinkTo,
} from "./links.ts"

const ideas = { target: "Ideas", path: "../Notes/Ideas.md", name: "Ideas" }

describe("the link of an .xlsx cell to what was picked", () => {
  it.each([
    [ideas, "../Notes/Ideas.md"],
    [{ ...ideas, heading: "Next steps" }, "../Notes/Ideas.md#Next steps"],
    // As Excel writes them: what an address cannot have is escaped, and
    // letters of other languages are not.
    [{ ...ideas, path: "My Ação #1 100%.md" }, "My%20Ação%20%231%20100%25.md"],
    [{ ...ideas, path: "a:b/c?.md" }, "a%3Ab/c%3F.md"],
  ])("%j is %s", (picked, to) => {
    expect(hyperlinkTo(picked)).toBe(to)
  })
})

describe("where the link of an .xlsx cell leads", () => {
  it.each([
    // A path is from the workbook's folder, and never a name to look for.
    ["Ideas.md", { link: "./Ideas.md" }],
    ["../Notes/Ideas.md", { link: "../Notes/Ideas.md" }],
    [
      "My%20Notes/Ideas.md#Next steps",
      { link: "./My%20Notes/Ideas.md#Next%20steps" },
    ],
    ["Ideas.md#Next%20steps", { link: "./Ideas.md#Next%20steps" }],
    ["My Notes/100%.md", { link: "./My%20Notes/100%25.md" }],
    [String.raw`..\Notes\Ideas.md`, { link: "../Notes/Ideas.md" }],
    ["https://example.com/a?b=1#c", { link: "https://example.com/a?b=1#c" }],
    ["mailto:a@example.com", { link: "mailto:a@example.com" }],
    ["#'My sheet'!B2", { place: "'My sheet'!B2" }],
    ["file:///C:/Costs.xlsx", undefined],
    [String.raw`C:\Costs.xlsx`, undefined],
    ["javascript:alert(1)", undefined],
  ])("%s", (to, where) => {
    expect(leadsTo(to)).toEqual(where)
  })
})

describe("the link of a .csv cell", () => {
  it.each([
    ["[[Ideas]]", { link: "[[Ideas]]", shown: "Ideas" }],
    [
      "[[Work/Ideas#Next|Tea]]",
      { link: "[[Work/Ideas#Next|Tea]]", shown: "Tea" },
    ],
    [
      "https://example.com/a",
      { link: "https://example.com/a", shown: "https://example.com/a" },
    ],
    ["see [[Ideas]]", undefined],
    ["[[]]", undefined],
    ["[[Ideas|Tea\nparty]]", undefined],
    ["[[a]] [[b]]", undefined],
    ["https://example.com and more", undefined],
    [12, undefined],
    [undefined, undefined],
  ])("in %j", (value, link) => {
    expect(csvLinkIn(value)).toEqual(link)
  })

  it("has the text the cell had, unless that is the target", () => {
    expect(wikilinkTo(ideas, "")).toBe("[[Ideas]]")
    expect(wikilinkTo(ideas, "Ideas")).toBe("[[Ideas]]")
    expect(wikilinkTo(ideas, "Tea")).toBe("[[Ideas|Tea]]")
    expect(wikilinkTo({ ...ideas, heading: "Next" }, "Tea [1]")).toBe(
      "[[Ideas#Next|Tea (1)]]",
    )
    expect(wikilinkTo(ideas, "[[Plan|Tea]]")).toBe("[[Ideas|Tea]]")
    // The name of the old target says nothing about the new one.
    expect(wikilinkTo(ideas, "[[Plan]]")).toBe("[[Ideas]]")
  })

  it("leaves its text when it is removed", () => {
    expect(withoutLink("[[Ideas|Tea]]")).toBe("Tea")
    expect(withoutLink("[[Ideas]]")).toBe("Ideas")
    expect(addressLink("https://example.com")).toBe(true)
    expect(addressLink("[[Ideas]]")).toBe(false)
  })
})

describe("typing [[ in a cell", () => {
  it.each([
    ["[", "[[", 0],
    ["Tea [", "Tea [[", 4],
    ["a[b", "a[[b", 1],
    ["", "[[", 0],
  ])("%j to %j is at %i", (before, now, at) => {
    expect(typedBrackets(before, now)).toBe(at)
  })

  it.each([
    ["", "["],
    ["", "[[Ideas]]"],
    ["[[Ideas]", "[[Ideas]]"],
    ["[[Ideas", "[[Idea"],
    ["=Table[", "=Table[["],
    ["[[a", "[[ab"],
  ])("%j to %j is none", (before, now) => {
    expect(typedBrackets(before, now)).toBeUndefined()
  })
})

it("a cell of several lines is linked in one", () => {
  expect(wikilinkTo(ideas, "Tea\r\nparty")).toBe("[[Ideas|Tea party]]")
})

it.each([{ heading: "Step [1]" }, { target: "a|b" }])(
  "a .csv link cannot have %j in it",
  (part) => {
    expect(wikilinkTo({ ...ideas, ...part }, "Tea")).toBeUndefined()
  },
)
